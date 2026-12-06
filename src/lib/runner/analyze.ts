import { registerAbortController, scheduleOrphanCleanup, updateJob } from "@/lib/jobs";
import type { JobCandidate } from "@/lib/jobs";
import type { SniffEngine } from "@/lib/contracts";
import { extractMediaCandidates } from "@/lib/extract/browser";
import { filterAndExpand, sortForDisplay } from "@/lib/extract/filter";
import type { AnalyzedCandidate } from "@/lib/extract/filter";
import { pickBestNodes } from "@/lib/extract/mirrors";
import { makeThumbnail, probeMedia } from "@/lib/extract/probe";

// How many candidates get probed/thumbnail'd in parallel — ffprobe and the ffmpeg
// frame grab both hit the remote CDN, so keep this polite.
const ENRICH_CONCURRENCY = 3;

// Some sites need a human in the loop before they ever expose media on a headless
// pass — a verification challenge, a click-to-play gate, a stubborn consent banner.
// Manual mode opens a real visible browser window so the user can handle it by hand,
// so it needs far more time than the default headless run.
const INTERACTIVE_TIMEOUT_MS = 5 * 60 * 1000;

export interface AnalyzeJobOptions {
  executablePath?: string;
  incognito?: boolean;
  userAgent?: string;
  engine?: SniffEngine;
}

/**
 * Runs one analysis to completion in the background. The route handler creates the job and
 * calls this without awaiting it; the app is a long-lived Node process, so the work keeps
 * running after the 202 response (see AGENTS.md).
 */
export async function runAnalyzeJob(
  jobId: string,
  pageUrl: string,
  interactive: boolean,
  browserOpts: AnalyzeJobOptions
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
    scheduleOrphanCleanup(jobId, () => {});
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
    scheduleOrphanCleanup(jobId, () => {});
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
