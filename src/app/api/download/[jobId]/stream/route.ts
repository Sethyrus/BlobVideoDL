import { getJob } from "@/lib/jobs";

export const runtime = "nodejs";

const POLL_MS = 400;

/** Server-Sent Events feed of a job's progress until it reaches done/error. */
export async function GET(req: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(interval);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const send = (data: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      };

      const interval = setInterval(() => {
        const job = getJob(jobId);
        if (!job) {
          send({ status: "error", message: "Trabajo no encontrado.", error: "not_found" });
          close();
          return;
        }
        send({
          status: job.status,
          message: job.message,
          percent: job.percent,
          error: job.error,
          savedPath: job.savedPath,
          candidates: job.candidates,
          discardedCount: job.discardedCount,
        });
        if (job.status === "done" || job.status === "error" || job.status === "cancelled") close();
      }, POLL_MS);

      req.signal.addEventListener("abort", close);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
