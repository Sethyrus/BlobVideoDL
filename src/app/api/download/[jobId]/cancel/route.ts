import { cancelJob, getJob } from "@/lib/jobs";

export const runtime = "nodejs";

/** Requests cancellation of a running job. The actual cleanup happens asynchronously in route.ts's runJob. */
export async function POST(_req: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const job = getJob(jobId);

  if (!job) {
    return Response.json({ error: "Trabajo no encontrado." }, { status: 404 });
  }
  if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
    return Response.json({ error: "El trabajo ya ha terminado." }, { status: 409 });
  }

  cancelJob(jobId);
  return Response.json({ ok: true }, { status: 202 });
}
