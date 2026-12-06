import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { createJob, deleteJob, registerAbortController, updateJob } from "@/lib/jobs";
import type { JobCandidate } from "@/lib/jobs";
import { isSniffEngine } from "@/lib/contracts";
import { extractMediaCandidates } from "@/lib/extract/browser";
import { filterAndExpand, sortForDisplay } from "@/lib/extract/filter";
import { pickBestNodes } from "@/lib/extract/mirrors";
import type { AnalyzedCandidate } from "@/lib/extract/filter";
import { makeThumbnail, probeMedia } from "@/lib/extract/probe";

export const runtime = "nodejs";
export const maxDuration = 600;

// How many candidates get probed/thumbnail'd in parallel — ffprobe and the ffmpeg
// frame grab both hit the remote CDN, so keep this polite.
const ENRICH_CONCURRENCY = 3;

// Some sites need a human in the loop before they ever expose media on a headless
// pass — a verification challenge, a click-to-play gate, a stubborn consent banner.
// Manual mode opens a real visible browser window so the user can handle it by hand,
// so it needs far more time than the default headless run.
const INTERACTIVE_TIMEOUT_MS = 5 * 60 * 1000;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const pageUrl = typeof body?.url === "string" ? body.url.trim() : "";
  const interactive = body?.interactive === true;
  const executablePath = typeof body?.executablePath === "string" ? body.executablePath.trim() || undefined : undefined;
  const incognito = body?.incognito === true;
  const userAgent = typeof body?.userAgent === "string" ? body.userAgent.trim() || undefined : undefined;
  // Optional override of the sniffing engine (default: Playwright for unattended runs, the
  // Network-only CDP engine for manual mode). Not exposed in the UI — for testing/diagnosis.
  const engine = isSniffEngine(body?.engine) ? body.engine : undefined;

  if (!pageUrl) {
    return Response.json({ error: 'Falta el campo "url".' }, { status: 400 });
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(pageUrl);
  } catch {
    return Response.json({ error: "La URL no es válida." }, { status: 400 });
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return Response.json({ error: "Solo se admiten URLs http/https." }, { status: 400 });
  }

  const jobId = crypto.randomUUID();
  createJob(jobId, "analyze");
  runAnalyzeJob(jobId, pageUrl, interactive, { executablePath, incognito, userAgent, engine });

  return Response.json({ jobId }, { status: 202 });
}

async function runAnalyzeJob(
  jobId: string,
  pageUrl: string,
  interactive: boolean,
  browserOpts: { executablePath?: string; incognito?: boolean; userAgent?: string; engine?: "playwright" | "cdp" }
) {
  const controller = new AbortController();
  registerAbortController(jobId, controller);
  const signal = controller.signal;

  try {
    updateJob(jobId, {
      status: "opening",
      message: interactive
        ? "Se abrió una ventana del navegador. Interactúa con la página si hace falta (verificación, clic en reproducir, etc.) y espera a que el vídeo empiece; la ventana se cerrará sola. Puedes pulsar Cancelar en cualquier momento."
        : "Escaneando la web y buscando medios…",
      percent: null,
    });

    const { candidates: raw, pageTitle } = await extractMediaCandidates(
      pageUrl,
      interactive
        ? {
            signal,
            headless: false,
            timeoutMs: INTERACTIVE_TIMEOUT_MS,
            executablePath: browserOpts.executablePath,
            incognito: browserOpts.incognito,
            userAgent: browserOpts.userAgent,
            engine: browserOpts.engine,
          }
        : {
            signal,
            executablePath: browserOpts.executablePath,
            incognito: browserOpts.incognito,
            userAgent: browserOpts.userAgent,
            engine: browserOpts.engine,
          }
    );
    if (raw.length === 0) {
      throw new Error(
        `No se encontró ninguna URL .m3u8/.mp4 en ${pageUrl}. El sitio puede necesitar un extractor específico, estar caído, o el vídeo estar protegido con DRM.`
      );
    }

    updateJob(jobId, {
      status: "extracting",
      message: `Encontrados ${raw.length} medios candidatos, filtrando…`,
      percent: null,
    });

    // The node the site assigned can be dead or crawling while a numbered sibling serves the same
    // URL fine — prefer the best one (see mirrors.ts) so the download doesn't sit at "Preparando…".
    const { candidates: reachable, moved } = await pickBestNodes(raw, { signal });
    if (moved > 0) console.log(`[analyze] ${moved} candidato(s) movidos a un nodo del CDN más rápido o que sí responde`);

    const { kept, discarded, unreachable } = await filterAndExpand(reachable, { signal });
    if (kept.length === 0) {
      throw new Error(
        discarded === 0
          ? "No quedó ningún medio válido tras el análisis."
          : unreachable === 0
            ? `Se descartaron los ${discarded} medios encontrados por parecer publicidad o placeholders del reproductor.`
            : unreachable === discarded
              ? `Se encontraron ${discarded} medios, pero ninguno responde: el servidor del vídeo puede estar caído o el enlace haber caducado. Prueba de nuevo en unos minutos.`
              : `Se descartaron ${discarded} medios: ${unreachable} no responden (servidor caído o enlace caducado) y el resto parecían publicidad o placeholders del reproductor.`
      );
    }

    // Enrich with real metadata (ffprobe) + a frame thumbnail. Each candidate runs both at the
    // same time, and a few candidates run side by side (a small pool, to stay polite with the
    // CDN) — so a slow server costs the longer of the two timeouts once, not the sum of them
    // across every candidate.
    let enriched = 0;
    let nextIndex = 0;
    updateJob(jobId, {
      status: "extracting",
      message: `Analizando ${kept.length} candidatos…`,
      percent: 0,
    });

    const enrichWorker = async () => {
      while (nextIndex < kept.length) {
        if (signal.aborted) throw makeAbortError();
        const candidate = kept[nextIndex++];
        const [meta, thumbnail] = await Promise.all([
          probeMedia(candidate.mediaUrl, candidate.headers, { signal, kind: candidate.kind }),
          makeThumbnail(candidate.mediaUrl, candidate.headers, { signal, kind: candidate.kind }),
        ]);
        candidate.width = meta.width ?? candidate.width;
        candidate.height = meta.height ?? candidate.height;
        candidate.durationSeconds = meta.durationSeconds;
        candidate.thumbnailDataUrl = thumbnail;
        enriched++;
        updateJob(jobId, {
          status: "extracting",
          message: `Analizando candidatos… ${enriched}/${kept.length}`,
          percent: Math.min(99, (enriched / kept.length) * 100),
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(ENRICH_CONCURRENCY, kept.length) }, enrichWorker));
    if (signal.aborted) throw makeAbortError();

    const sorted = sortForDisplay(kept).map((candidate, index) => toJobCandidate(candidate, index));
    updateJob(jobId, {
      status: "done",
      message:
        sorted.length === 1
          ? "Listo: 1 medio disponible."
          : `Listo: ${sorted.length} medios disponibles.`,
      percent: 100,
      candidates: sorted,
      discardedCount: discarded,
      pageTitle,
    });
    scheduleAnalyzeCleanup(jobId);
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    if (isAbort) {
      updateJob(jobId, { status: "cancelled", message: "Cancelado.", percent: null });
    } else {
      updateJob(jobId, {
        status: "error",
        message: "Error.",
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // A cancelled/failed job never reaches the success path below — without this it
    // would stay in memory forever instead of expiring like a finished job does.
    scheduleAnalyzeCleanup(jobId);
  }
}

function toJobCandidate(candidate: AnalyzedCandidate, index: number): JobCandidate {
  return {
    id: `c${index}`,
    mediaUrl: candidate.mediaUrl,
    headers: candidate.headers,
    kind: candidate.kind,
    bytes: candidate.bytes,
    width: candidate.width,
    height: candidate.height,
    durationSeconds: candidate.durationSeconds,
    thumbnailDataUrl: candidate.thumbnailDataUrl,
  };
}

function makeAbortError(): Error {
  const err = new Error("Análisis cancelado.");
  err.name = "AbortError";
  return err;
}

// Analyze jobs hold no temp files; the cleanup just keeps the in-memory job around
// long enough for a client that started it and disappeared to not leak entries.
function scheduleAnalyzeCleanup(jobId: string) {
  setTimeout(() => deleteJob(jobId), 30 * 60 * 1000);
}
