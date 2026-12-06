import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { createJob, updateJob } from "@/lib/jobs";
import { isMediaKind, parseHeaders, type MediaCandidate } from "@/lib/contracts";
import { runDownloadJob } from "@/lib/runner/download";

export const runtime = "nodejs";
export const maxDuration = 3600;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  // The download always targets a concrete media URL picked by the user from an
  // /api/analyze result — headers ride along because some CDNs bind their signed
  // URLs to the User-Agent/Referer that requested them.
  const mediaUrl = typeof body?.url === "string" ? body.url.trim() : "";
  const outputDir = typeof body?.outputDir === "string" && body.outputDir.trim() ? body.outputDir.trim() : null;
  // Display-only: lets a reloaded/second-tab downloads screen show a real card
  // (thumbnail, resolution, source) instead of a bare progress bar (see /api/jobs).
  const sourceUrl = typeof body?.sourceUrl === "string" && body.sourceUrl.trim() ? body.sourceUrl.trim() : undefined;
  const candidate: MediaCandidate | undefined =
    body?.candidate && typeof body.candidate === "object" ? (body.candidate as MediaCandidate) : undefined;
  // `kind` is a first-class field: it's what makes ffmpeg's HLS-only flags apply to a
  // manifest whose URL has no `.m3u8` extension. `candidate.kind` is only a fallback for
  // older clients; `candidate` itself stays display-only (see /api/jobs).
  const candidateKind = candidate && isMediaKind(candidate.kind) ? candidate.kind : undefined;
  const kind = isMediaKind(body?.kind) ? body.kind : candidateKind;
  // Optional name the user chose (usually the page title); sanitized by filenameFor.
  const preferredName = typeof body?.fileName === "string" && body.fileName.trim() ? body.fileName : undefined;
  const headers = parseHeaders(body?.headers);

  if (!mediaUrl) {
    return Response.json({ error: 'Falta el campo "url".' }, { status: 400 });
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(mediaUrl);
  } catch {
    return Response.json({ error: "La URL no es válida." }, { status: 400 });
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return Response.json({ error: "Solo se admiten URLs http/https." }, { status: 400 });
  }

  const jobId = crypto.randomUUID();
  createJob(jobId, "download");
  updateJob(jobId, { sourceUrl, sourceCandidate: candidate });
  void runDownloadJob(jobId, mediaUrl, headers, outputDir, preferredName, kind);

  return Response.json({ jobId }, { status: 202 });
}
