import { chromium, type Page } from "playwright";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

const MEDIA_URL_RE = /\.(m3u8|mp4)(\?|$)/i;
const MEDIA_URL_FULL_RE = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/i;
const PACKED_SCRIPT_RE =
  /eval\(function\(p,a,c,k,e,[dr]?\)\{.*?\}\('(.*?)',(\d+),(\d+),'(.*?)'\.split\('\|'\)/s;

export interface ExtractResult {
  mediaUrl: string;
  headers: Record<string, string>;
}

/**
 * Loads a page that plays video via blob:/MediaSource (hls.js, JWPlayer, ...) in a
 * real headless browser and sniffs the network for the underlying .m3u8/.mp4 the
 * player actually requests. Masking navigator.webdriver is required — several of
 * these embed hosts refuse to initialize the player when they detect automation.
 *
 * Fallback: some sites (packed-site.example) ship the signed media URL inside their player
 * iframe's HTML, obfuscated with the Dean Edwards JavaScript packer
 * (eval(function(p,a,c,k,e,d){...})). Their player setup races its own jwplayer.js
 * load and sometimes never starts (jwplayer is not defined), so no network request
 * is ever made to sniff. When sniffing comes up empty we scan every frame's HTML,
 * unpack any packed payload found and pull the media URL straight out of it.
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

    let result = await found;
    if (!result && !signal?.aborted) {
      result = await extractFromFrames(page, pageUrl);
    }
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

/**
 * Scans every frame's HTML for a media URL, unpacking Dean Edwards-packed inline
 * scripts first. Last resort when the network sniffer finds nothing because the
 * site's player failed to start on its own.
 */
async function extractFromFrames(page: Page, pageUrl: string): Promise<ExtractResult | null> {
  for (const frame of page.frames()) {
    const html = await frame.content().catch(() => null);
    if (!html) continue;

    // Plain URL in markup/inline config first — cheapest check.
    const plain = html.match(MEDIA_URL_FULL_RE)?.[0];
    if (plain) return resultFor(plain, pageUrl);

    const packed = html.match(PACKED_SCRIPT_RE);
    if (!packed) continue;

    try {
      const [, payload, radixStr, countStr, words] = packed;
      const dict = words.split("|");
      const radix = parseInt(radixStr);
      const count = parseInt(countStr);
      const unpacked = payload.replace(/\w+/g, (token) => {
        const index = parseInt(token, radix);
        return Number.isInteger(index) && index < count && dict[index] ? dict[index] : token;
      });
      const found = unpacked.match(MEDIA_URL_FULL_RE)?.[0];
      if (found) return resultFor(found, pageUrl);
    } catch {
      // malformed/unexpected packer variant — keep scanning other frames
    }
  }
  return null;
}

function resultFor(mediaUrl: string, pageUrl: string): ExtractResult {
  return {
    mediaUrl,
    headers: { "user-agent": USER_AGENT, referer: new URL(pageUrl).origin + "/" },
  };
}
