import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { createJob, deleteJob, registerAbortController, updateJob } from "@/lib/jobs";
import type { JobCandidate } from "@/lib/jobs";
import { extractMediaCandidates } from "@/lib/extract/browser";
import { filterAndExpand, sortForDisplay } from "@/lib/extract/filter";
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
  const engine = body?.engine === "playwright" || body?.engine === "cdp" ? body.engine : undefined;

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

    const raw = await extractMediaCandidates(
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

    const { kept, discarded, unreachable } = await filterAndExpand(raw, { signal });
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

    // Enrich with real metadata (ffprobe) + a frame thumbnail, politely in parallel.
    let enriched = 0;
    updateJob(jobId, {
      status: "extracting",
      message: `Analizando ${kept.length} candidatos…`,
      percent: 0,
    });

    for (let i = 0; i < kept.length; i += ENRICH_CONCURRENCY) {
      if (signal.aborted) throw makeAbortError();
      const batch = kept.slice(i, i + ENRICH_CONCURRENCY);
      await Promise.all(
        batch.map(async (candidate) => {
          const meta = await probeMedia(candidate.mediaUrl, candidate.headers, { signal });
          candidate.width = meta.width ?? candidate.width;
          candidate.height = meta.height ?? candidate.height;
          candidate.durationSeconds = meta.durationSeconds;
        })
      );
      enriched += batch.length;
      updateJob(jobId, {
        status: "extracting",
        message: `Analizando candidatos… ${enriched}/${kept.length}`,
        percent: Math.min(90, (enriched / (kept.length + 1)) * 100),
      });
    }

    // Thumbnails last so progress can reflect them separately.
    enriched = 0;
    for (const candidate of kept) {
      if (signal.aborted) throw makeAbortError();
      candidate.thumbnailDataUrl = await makeThumbnail(candidate.mediaUrl, candidate.headers, { signal });
      enriched++;
      updateJob(jobId, {
        status: "extracting",
        message: `Generando miniaturas… ${enriched}/${kept.length}`,
        percent: Math.min(99, 90 + (enriched / kept.length) * 10),
      });
    }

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
