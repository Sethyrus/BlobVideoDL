import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  INTERACTIVE_GRACE_MS,
  MAX_SNIFF_BODY_BYTES,
  MEDIA_URL_RE,
  SNIFFABLE_CONTENT_TYPE_RE,
  USER_AGENT,
  candidatesFromHtmls,
  cleanPageTitle,
  createCollector,
  defaultHeadersFor,
  kindOf,
  makeAbortError,
  manifestKindFromMime,
  mergeCandidates,
  traceNetwork,
  urlsFromBody,
  type ExtractionResult,
} from "./sniff-core";

import type { SniffedMedia } from "../contracts";

/**
 * A second sniffing engine that drives the browser through the DevTools protocol by hand,
 * enabling **only the `Network` domain** (plus `Target`, to follow iframes and tabs).
 *
 * Why not just use Playwright? Some sites (via a third-party bot-detection script) detect Playwright's
 * footprint and blank the page a couple of seconds after load. Measured against the real
 * site with a normally-launched browser:
 *   - Network only            → page stays alive, resolve-API body readable
 *   - Network + Page          → page stays alive
 *   - Network + Runtime       → page blanked to about:blank
 * Playwright always enables `Runtime`; this engine never does, so there is nothing for the
 * page to notice. It also launches the browser with no automation flags at all, which is
 * what lets a human actually use the page in manual mode.
 *
 * Trade-offs vs. the Playwright engine: no automated play-button "pokes" (they need DOM/
 * Runtime access) and no scan of HTML that exists only in the live DOM — documents are
 * scanned from their network response bodies instead. That's why unattended analysis still
 * uses Playwright and this engine is the manual-mode default.
 */

/** The browser couldn't be started or attached to; the caller may fall back to another engine. */
export class CdpLaunchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CdpLaunchError";
  }
}

const LAUNCH_TIMEOUT_MS = 20000;
const CDP_CALL_TIMEOUT_MS = 15000;

type CdpEvent = { method: string; params: any; sessionId?: string };

/** Minimal flattened-session CDP client over the browser's WebSocket. */
class CdpClient {
  private nextId = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners: Array<(ev: CdpEvent) => void> = [];

  private constructor(private ws: WebSocket) {
    ws.addEventListener("message", (msg) => {
      const data = JSON.parse(String(msg.data));
      if (data.id !== undefined) {
        const p = this.pending.get(data.id);
        if (!p) return;
        this.pending.delete(data.id);
        if (data.error) p.reject(new Error(data.error.message ?? "CDP error"));
        else p.resolve(data.result ?? {});
      } else if (data.method) {
        for (const l of this.listeners) l(data as CdpEvent);
      }
    });
    ws.addEventListener("close", () => {
      for (const p of this.pending.values()) p.reject(new Error("CDP connection closed"));
      this.pending.clear();
    });
  }

  static connect(url: string): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener("open", () => resolve(new CdpClient(ws)), { once: true });
      ws.addEventListener("error", () => reject(new Error("no se pudo abrir el WebSocket de depuración")), { once: true });
    });
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} agotó el tiempo`));
      }, CDP_CALL_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  onEvent(listener: (ev: CdpEvent) => void) {
    this.listeners.push(listener);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

function headerValue(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

export async function extractWithCdp(
  pageUrl: string,
  opts: {
    executablePath: string;
    headless: boolean;
    timeoutMs: number;
    signal?: AbortSignal;
    incognito?: boolean;
    userAgent?: string;
  }
): Promise<ExtractionResult> {
  const { executablePath, headless, timeoutMs, signal } = opts;
  if (signal?.aborted) throw makeAbortError();

  const profileDir = mkdtempSync(path.join(tmpdir(), "blobdl-profile-"));
  let child: ChildProcess | null = null;
  let client: CdpClient | null = null;
  let childExited = false;

  const cleanup = async () => {
    client?.send("Browser.close").catch(() => {});
    client?.close();
    if (child && !childExited) {
      await new Promise<void>((resolve) => {
        const kill = setTimeout(() => {
          child?.kill("SIGKILL");
          resolve();
        }, 2000);
        child!.once("exit", () => (clearTimeout(kill), resolve()));
      });
    }
    // Only ever our own mkdtemp directory. The browser can hold files a moment after exit.
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // leftover temp profile is harmless
    }
  };

  const onAbort = () => {
    client?.send("Browser.close").catch(() => {});
    child?.kill("SIGKILL");
  };
  signal?.addEventListener("abort", onAbort);

  try {
    // No automation flags (--enable-automation, --no-sandbox, --disable-extensions, ...):
    // only what's needed to start clean and expose DevTools on an ephemeral loopback port.
    const args = [
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
    ];
    if (headless) args.push("--headless=new", "--mute-audio");
    if (opts.incognito) args.push("--incognito");
    // Headless Chromium advertises "HeadlessChrome"; give it the same UA the Playwright engine uses.
    if (opts.userAgent) args.push(`--user-agent=${opts.userAgent}`);
    else if (headless) args.push(`--user-agent=${USER_AGENT}`);
    args.push("about:blank");

    child = spawn(executablePath, args, { stdio: "ignore" });
    const spawnFailure = new Promise<never>((_, reject) => {
      child!.once("error", (err) => reject(new CdpLaunchError(`no se pudo ejecutar el navegador: ${err.message}`)));
    });
    child.once("exit", () => {
      childExited = true;
    });

    const wsUrl = await Promise.race([waitForDevToolsEndpoint(profileDir, () => childExited, signal), spawnFailure]);
    try {
      client = await CdpClient.connect(wsUrl);
    } catch (err) {
      throw new CdpLaunchError(err instanceof Error ? err.message : String(err));
    }

    const collector = createCollector(timeoutMs, {
      signal,
      graceMs: headless ? undefined : INTERACTIVE_GRACE_MS,
    });
    child.once("exit", () => collector.finishNow()); // the user closed the window

    const cdp = client;
    const htmlCandidates: SniffedMedia[] = [];
    const sessions = new Set<string>();
    let mainSession: string | null = null;
    let mainTargetId: string | null = null;
    let ua = opts.userAgent || (headless ? USER_AGENT : "");
    // requestId -> data we need when the response/body arrives (ids are unique per session).
    const requestHeaders = new Map<string, Record<string, string>>();
    const bodyWanted = new Map<string, "body" | "html">();

    const headersForMedia = (reqHeaders?: Record<string, string>): Record<string, string> => {
      const userAgent = headerValue(reqHeaders, "user-agent") || ua || USER_AGENT;
      const referer = headerValue(reqHeaders, "referer") || new URL(pageUrl).origin + "/";
      return { "user-agent": userAgent, referer };
    };

    const readBody = async (sessionId: string, requestId: string): Promise<string | null> => {
      try {
        const res = await cdp.send("Network.getResponseBody", { requestId }, sessionId);
        const text: string = res.base64Encoded ? Buffer.from(res.body, "base64").toString("utf8") : res.body;
        return text.length > MAX_SNIFF_BODY_BYTES ? null : text;
      } catch {
        return null; // body evicted, or the target is gone — nothing to sniff
      }
    };

    cdp.onEvent((ev) => {
      const sid = ev.sessionId;

      // Follow cross-origin iframes / workers spawned inside an attached target.
      if (ev.method === "Target.attachedToTarget") {
        void attach(ev.params.sessionId, ev.params.targetInfo?.type);
        return;
      }
      // New tabs/windows (the user opened one, or an ad popup): sniff them too.
      if (ev.method === "Target.targetCreated") {
        const info = ev.params.targetInfo;
        if (info?.type !== "page") return;
        if (headless && mainSession) {
          // Unattended: popups are ads, same as the Playwright engine closes them.
          void cdp.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
          return;
        }
        void cdp.send("Target.attachToTarget", { targetId: info.targetId, flatten: true }).then(
          (r) => attach(r.sessionId, "page"),
          () => {}
        );
        return;
      }
      if (!sid || !sessions.has(sid) || collector.isFinished()) return;

      if (ev.method === "Network.requestWillBeSent") {
        requestHeaders.set(`${sid}:${ev.params.requestId}`, ev.params.request?.headers ?? {});
        return;
      }

      if (ev.method === "Network.responseReceived") {
        const { requestId, response, type } = ev.params;
        const url: string = response.url;
        const key = `${sid}:${requestId}`;
        if (process.env.BLOBDL_TRACE) {
          const len = headerValue(response.headers, "content-length") ?? "?";
          traceNetwork(`${type ?? "-"} ${response.status} ${response.mimeType ?? "-"} ${len}B ${MEDIA_URL_RE.test(url) ? "[MATCH] " : ""}${url}`);
        }
        if (MEDIA_URL_RE.test(url)) {
          collector.add({
            mediaUrl: url,
            headers: headersForMedia(requestHeaders.get(key)),
            kind: kindOf(url),
            source: "network",
          });
          return;
        }
        const contentType = headerValue(response.headers, "content-type") ?? response.mimeType ?? "";
        const manifestKind = manifestKindFromMime(contentType);
        if (manifestKind) {
          collector.add({ mediaUrl: url, headers: headersForMedia(requestHeaders.get(key)), kind: manifestKind, source: "network" });
          return;
        }
        if (SNIFFABLE_CONTENT_TYPE_RE.test(contentType)) bodyWanted.set(key, "body");
        else if (type === "Document" && /text\/html/i.test(contentType)) bodyWanted.set(key, "html");
        return;
      }

      if (ev.method === "Network.loadingFinished") {
        const key = `${sid}:${ev.params.requestId}`;
        const wanted = bodyWanted.get(key);
        requestHeaders.delete(key);
        if (!wanted) return;
        bodyWanted.delete(key);
        void readBody(sid, ev.params.requestId).then((body) => {
          if (body === null || collector.isFinished()) return;
          if (wanted === "body") {
            for (const mediaUrl of urlsFromBody(body)) {
              collector.add({
                mediaUrl,
                headers: headersForMedia(),
                kind: kindOf(mediaUrl),
                source: "body",
              });
            }
          } else {
            // Kept apart and merged at the end, like the Playwright engine's frame scan:
            // an HTML hit must not start the grace window of the live-network collection.
            const hits = candidatesFromHtmls([body], headersForMedia());
            for (const hit of hits) {
              if (!htmlCandidates.some((c) => c.mediaUrl === hit.mediaUrl)) htmlCandidates.push(hit);
            }
          }
        });
        return;
      }

      if (ev.method === "Network.loadingFailed") {
        const key = `${sid}:${ev.params.requestId}`;
        requestHeaders.delete(key);
        bodyWanted.delete(key);
      }
    });

    async function attach(sessionId: string, type?: string) {
      if (sessions.has(sessionId)) return;
      sessions.add(sessionId);
      try {
        await cdp.send("Network.enable", {}, sessionId);
        // Follow this target's own children (OOPIFs, workers). Never Runtime.enable.
        await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
      } catch {
        // workers and short-lived targets reject some domains — not fatal
        if (type === "page") sessions.delete(sessionId);
      }
    }

    // Attach to the initial tab and watch for new ones.
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    const { targetInfos } = await cdp.send("Target.getTargets");
    const firstPage = (targetInfos as Array<{ type: string; targetId: string }>).find((t) => t.type === "page");
    if (!firstPage) throw new CdpLaunchError("el navegador no abrió ninguna pestaña");
    const attached = await cdp.send("Target.attachToTarget", { targetId: firstPage.targetId, flatten: true });
    mainTargetId = firstPage.targetId;
    mainSession = attached.sessionId as string;
    await attach(mainSession, "page");

    if (!ua) {
      // Headed browser keeps its natural UA; ask it so fallback headers match what it really sends.
      ua = (await cdp.send("Browser.getVersion").catch(() => ({}))).userAgent ?? "";
    }

    // Everything is armed — only now start loading, so no early request is missed.
    const nav = await cdp.send("Page.navigate", { url: pageUrl }, mainSession);
    const navigationError: string | null = nav.errorText ?? null;
    if (navigationError) collector.finishNow();

    let candidates = await collector.done;
    if (signal?.aborted) throw makeAbortError();

    // Let in-flight body reads settle a moment: the HTML scan runs after collection ends.
    await new Promise((r) => setTimeout(r, 300));
    candidates = mergeCandidates(candidates, htmlCandidates);

    if (candidates.length === 0 && navigationError) {
      throw new Error(`No se pudo cargar la página (${navigationError}). Comprueba la URL o tu conexión.`);
    }

    // The Target domain (not Runtime) already carries each tab's title — reading it keeps
    // the page unaware of us, which is the whole point of this engine.
    let pageTitle: string | undefined;
    try {
      const { targetInfos } = await cdp.send("Target.getTargets");
      const main = (targetInfos as Array<{ targetId: string; title?: string }>).find((t) => t.targetId === mainTargetId);
      pageTitle = cleanPageTitle(main?.title);
    } catch {
      // browser already gone (user closed the window) — the name just falls back to the host
    }
    return { candidates, pageTitle };
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await cleanup();
  }
}

/**
 * With --remote-debugging-port=0 Chromium picks a free port and writes it (plus the
 * browser's WebSocket path) to <profile>/DevToolsActivePort.
 */
async function waitForDevToolsEndpoint(
  profileDir: string,
  hasExited: () => boolean,
  signal?: AbortSignal
): Promise<string> {
  const file = path.join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw makeAbortError();
    if (hasExited()) throw new CdpLaunchError("el navegador se cerró antes de iniciar");
    if (existsSync(file)) {
      const [port, wsPath] = readFileSync(file, "utf8").split("\n");
      if (port && wsPath) return `ws://127.0.0.1:${port.trim()}${wsPath.trim()}`;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new CdpLaunchError("el navegador no expuso el puerto de depuración a tiempo");
}
