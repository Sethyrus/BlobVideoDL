import { getJob, cancelJob } from "@/lib/jobs";

const TERMINAL_STATUSES = new Set(["done", "error", "cancelled"]);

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
        // Reached when the client disconnects (tab closed, navigated away) before the
        // job finished on its own — without this the browser/ffmpeg process behind it
        // would keep running indefinitely with nobody left to see the result.
        const job = getJob(jobId);
        if (job && !TERMINAL_STATUSES.has(job.status)) {
          cancelJob(jobId);
        }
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
          errorDetail: job.errorDetail,
          savedPath: job.savedPath,
          fileName: job.fileName,
          candidates: job.candidates,
          discardedCount: job.discardedCount,
        });
        if (TERMINAL_STATUSES.has(job.status)) close();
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
