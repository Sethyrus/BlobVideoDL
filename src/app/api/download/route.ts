import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractMediaUrl } from "@/lib/extract/browser";
import { downloadToMp4 } from "@/lib/extract/ffmpeg";
import { createJob, updateJob, scheduleOrphanCleanup } from "@/lib/jobs";

export const runtime = "nodejs";
export const maxDuration = 3600;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const pageUrl = typeof body?.url === "string" ? body.url.trim() : "";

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
  runJob(jobId, pageUrl);

  return Response.json({ jobId }, { status: 202 });
}

async function runJob(jobId: string, pageUrl: string) {
  let dir: string | null = null;
  try {
    updateJob(jobId, {
      status: "opening",
      message: "Abriendo la página en un navegador y buscando el vídeo…",
      percent: null,
    });

    const { mediaUrl, headers } = await extractMediaUrl(pageUrl);

    updateJob(jobId, { status: "extracting", message: "Vídeo encontrado, empezando la descarga…", percent: 0 });

    dir = await mkdtemp(path.join(tmpdir(), "blobdl-"));
    const outPath = path.join(dir, "output.mp4");

    await downloadToMp4(mediaUrl, headers, outPath, (progress) => {
      updateJob(jobId, { status: "downloading", message: progress.message, percent: progress.percent });
    });

    updateJob(jobId, { status: "done", message: "Listo.", percent: 100, filePath: outPath });
    scheduleOrphanCleanup(jobId, () => {
      if (dir) rm(dir, { recursive: true, force: true }).catch(() => {});
    });
  } catch (err) {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    updateJob(jobId, {
      status: "error",
      message: "Error.",
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
