import { chromium, type Page } from "playwright";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

const MEDIA_URL_RE = /\.(m3u8|mp4)(\?|$)/i;

export interface ExtractResult {
  mediaUrl: string;
  headers: Record<string, string>;
}

/**
 * Loads a page that plays video via blob:/MediaSource (hls.js, JWPlayer, ...) in a
 * real headless browser and sniffs the network for the underlying .m3u8/.mp4 the
 * player actually requests. Masking navigator.webdriver is required — several of
 * these embed hosts refuse to initialize the player when they detect automation.
 */
export async function extractMediaUrl(
  pageUrl: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<ExtractResult> {
  const timeoutMs = opts.timeoutMs ?? 20000;
  const signal = opts.signal;

  if (signal?.aborted) throw makeAbortError();

  const browser = await chromium.launch({ headless: true });

  const onAbort = () => {
    browser.close().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort);

  try {
    const context = await browser.newContext({ userAgent: USER_AGENT });
    const page = await context.newPage();

    context.on("page", (popup) => {
      if (popup !== page) popup.close().catch(() => {});
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });

    const found = waitForMediaResponse(page, timeoutMs);

    await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs }).catch(() => {});
    try {
      await page.mouse.click(200, 200);
    } catch {
      // some sites don't need/allow this; ignore
    }

    const result = await found;
    if (signal?.aborted) throw makeAbortError();
    if (!result) {
      throw new Error(
        `No se encontró ninguna URL .m3u8/.mp4 en ${pageUrl}. El sitio puede necesitar un extractor específico, estar caído, o el vídeo estar protegido con DRM.`
      );
    }
    return result;
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await browser.close().catch(() => {});
  }
}

function makeAbortError(): Error {
  const err = new Error("Extracción cancelada.");
  err.name = "AbortError";
  return err;
}

function waitForMediaResponse(page: Page, timeoutMs: number): Promise<ExtractResult | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: ExtractResult | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);

    page.on("response", (res) => {
      if (done) return;
      const url = res.url();
      if (MEDIA_URL_RE.test(url)) {
        finish({ mediaUrl: url, headers: res.request().headers() });
      }
    });
  });
}
