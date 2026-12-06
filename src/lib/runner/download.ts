import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { downloadToMp4, type MediaKind } from "@/lib/extract/ffmpeg";
import { filenameFor, uniqueFileName } from "@/lib/filename";
import { getJob, registerAbortController, scheduleOrphanCleanup, updateJob } from "@/lib/jobs";

// How long the "preparing" phase may stay silent before we tell the user it is slow.
const PREPARING_HINT_MS = 15000;

/**
 * Downloads/remuxes one candidate to completion in the background. The route handler creates
 * the job and calls this without awaiting it (see AGENTS.md).
 */
export async function runDownloadJob(
  jobId: string,
  mediaUrl: string,
  headers: Record<string, string>,
  outputDir: string | null,
  preferredName?: string,
  kind?: MediaKind
) {
  const controller = new AbortController();
  registerAbortController(jobId, controller);

  // Direct-save mode (outputDir given, e.g. from the Electron shell) writes straight into the
  // user's chosen folder and is never cleaned up automatically — it's their real destination,
  // not a temp file. Plain-browser mode keeps the old temp dir + /file + blob-download flow.
  let tempDir: string | null = null;
  let outPath: string | null = null;
  // A chosen name must never overwrite an existing file in the user's folder.
  const fileName = outputDir
    ? uniqueFileName(outputDir, filenameFor(mediaUrl, preferredName))
    : filenameFor(mediaUrl, preferredName);
  let preparingHint: ReturnType<typeof setTimeout> | null = null;

  try {
    updateJob(jobId, {
      status: "extracting",
      message: "Preparando la descarga del medio seleccionado…",
      percent: 0,
    });

    if (outputDir) {
      outPath = path.join(outputDir, fileName);
    } else {
      tempDir = await mkdtemp(path.join(tmpdir(), "blobdl-"));
      outPath = path.join(tempDir, "output.mp4");
    }

    // ffmpeg stays silent while it opens the input (an MP4 with its index at the end has to
    // be read from the far end first). On a slow CDN node that can take minutes, and the
    // user would stare at an unchanged "Preparando…" — say what's going on instead.
    preparingHint = setTimeout(() => {
      if (getJob(jobId)?.status === "extracting") {
        updateJob(jobId, {
          message:
            "Conectando con el servidor del vídeo… está tardando más de lo normal (probablemente el servidor va lento). Puedes cancelar y volver a analizar el enlace para probar con otro servidor.",
        });
      }
    }, PREPARING_HINT_MS);

    await downloadToMp4(
      mediaUrl,
      headers,
      outPath,
      (progress) => {
        updateJob(jobId, { status: "downloading", message: progress.message, percent: progress.percent });
      },
      { signal: controller.signal, kind }
    );

    if (outputDir) {
      updateJob(jobId, { status: "done", message: "Listo.", percent: 100, savedPath: outPath, fileName });
    } else {
      updateJob(jobId, { status: "done", message: "Listo.", percent: 100, filePath: outPath, fileName });
      scheduleOrphanCleanup(jobId, () => {
        if (tempDir) rm(tempDir, { recursive: true, force: true }).catch(() => {});
      });
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";

    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    } else if (outPath) {
      // Direct-save mode: only remove the partial output file itself, never the user's folder.
      await unlink(outPath).catch(() => {});
    }

    if (isAbort) {
      updateJob(jobId, { status: "cancelled", message: "Cancelado.", percent: null });
    } else {
      const rawDetail = err instanceof Error ? (err as Error & { detail?: unknown }).detail : undefined;
      const detail = typeof rawDetail === "string" ? rawDetail : undefined;
      updateJob(jobId, {
        status: "error",
        message: "Error.",
        error: err instanceof Error ? err.message : String(err),
        errorDetail: detail,
      });
    }
    // A cancelled/failed job never reaches the success path above — without this it
    // would stay in memory forever instead of expiring like a finished job does.
    scheduleOrphanCleanup(jobId, () => {});
  } finally {
    if (preparingHint) clearTimeout(preparingHint);
  }
}
