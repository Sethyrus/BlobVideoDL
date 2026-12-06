import { NextRequest } from "next/server";
import { listJobs } from "@/lib/jobs";
import type { JobKind } from "@/lib/jobs";
import type { JobSummary } from "@/lib/contracts";

export const runtime = "nodejs";

/** Lets a reloaded page or a second tab reconstruct the "downloads in progress" screen. */
export async function GET(req: NextRequest) {
  const kind = req.nextUrl.searchParams.get("kind") as JobKind | null;
  const jobs: JobSummary[] = listJobs()
    .filter((job) => !kind || job.kind === kind)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((job) => ({
      id: job.id,
      kind: job.kind,
      status: job.status,
      message: job.message,
      percent: job.percent,
      createdAt: job.createdAt,
      savedPath: job.savedPath,
      fileName: job.fileName,
      error: job.error,
      errorDetail: job.errorDetail,
      sourceUrl: job.sourceUrl,
      candidate: job.sourceCandidate,
    }));
  return Response.json({ jobs });
}
