import { createReadStream } from "node:fs";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { getJob, deleteJob, cancelOrphanCleanup } from "@/lib/jobs";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const job = getJob(jobId);

  if (!job) {
    return Response.json({ error: "Trabajo no encontrado." }, { status: 404 });
  }
  if (job.status !== "done" || !job.filePath) {
    return Response.json({ error: "El archivo todavía no está listo." }, { status: 409 });
  }

  cancelOrphanCleanup(jobId);

  const stats = await stat(job.filePath);
  const nodeStream = createReadStream(job.filePath);
  const dir = path.dirname(job.filePath);

  nodeStream.on("close", () => {
    rm(dir, { recursive: true, force: true }).catch(() => {});
    deleteJob(jobId);
  });

  return new Response(Readable.toWeb(nodeStream) as unknown as ReadableStream, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(stats.size),
      "Content-Disposition": 'attachment; filename="video.mp4"',
    },
  });
}
