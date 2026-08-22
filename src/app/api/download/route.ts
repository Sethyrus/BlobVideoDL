import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractMediaUrl } from "@/lib/extract/browser";
import { downloadToMp4 } from "@/lib/extract/ffmpeg";
import { createJob, updateJob, registerAbortController, scheduleOrphanCleanup } from "@/lib/jobs";

export const runtime = "nodejs";
export const maxDuration = 3600;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const pageUrl = typeof body?.url === "string" ? body.url.trim() : "";
  const outputDir = typeof body?.outputDir === "string" && body.outputDir.trim() ? body.outputDir.trim() : null;

  if (!pageUrl) {
    return Response.json({ error: 'Falta el campo "url".' }, { status: 400 });
  }
  try {
    new URL(pageUrl);
  } catch {
    return Response.json({ error: "La URL no es válida." }, { status: 400 });
  }

  const jobId = crypto.randomUUID();
  createJob(jobId);
  runJob(jobId, pageUrl, outputDir);

  return Response.json({ jobId }, { status: 202 });
}

function filenameFor(pageUrl: string): string {
  const slug =
    new URL(pageUrl).pathname
      .split("/")
      .filter(Boolean)
      .pop()
      ?.replace(/[^a-zA-Z0-9_-]/g, "") || "video";
  return `${slug}-${Date.now()}.mp4`;
}

async function runJob(jobId: string, pageUrl: string, outputDir: string | null) {
  const controller = new AbortController();
  registerAbortController(jobId, controller);

  // Direct-save mode (outputDir given, e.g. from the Electron shell) writes straight into the
  // user's chosen folder and is never cleaned up automatically — it's their real destination,
  // not a temp file. Plain-browser mode keeps the old temp dir + /file + blob-download flow.
  let tempDir: string | null = null;
  let outPath: string | null = null;

  try {
    updateJob(jobId, {
      status: "opening",
      message: "Abriendo la página en un navegador y buscando el vídeo…",
      percent: null,
    });

    const { mediaUrl, headers } = await extractMediaUrl(pageUrl, { signal: controller.signal });

    updateJob(jobId, { status: "extracting", message: "Vídeo encontrado, empezando la descarga…", percent: 0 });

    if (outputDir) {
      outPath = path.join(outputDir, filenameFor(pageUrl));
    } else {
      tempDir = await mkdtemp(path.join(tmpdir(), "blobdl-"));
      outPath = path.join(tempDir, "output.mp4");
    }

    await downloadToMp4(
      mediaUrl,
      headers,
      outPath,
      (progress) => {
        updateJob(jobId, { status: "downloading", message: progress.message, percent: progress.percent });
      },
      { signal: controller.signal }
    );

    if (outputDir) {
      updateJob(jobId, { status: "done", message: "Listo.", percent: 100, savedPath: outPath });
    } else {
      updateJob(jobId, { status: "done", message: "Listo.", percent: 100, filePath: outPath });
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
      updateJob(jobId, {
        status: "error",
        message: "Error.",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
