import { getJob, cancelJob, addWatcher, removeWatcher } from "@/lib/jobs";
import type { StreamEvent } from "@/lib/contracts";

const TERMINAL_STATUSES = new Set(["done", "error", "cancelled"]);

export const runtime = "nodejs";

const POLL_MS = 400;

/** Server-Sent Events feed of a job's progress until it reaches done/error. */
export async function GET(req: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const encoder = new TextEncoder();

  addWatcher(jobId);

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(interval);
        // Reached when a watcher disconnects (tab closed, navigated away) before the
        // job finished on its own. Only cancel once the *last* watcher is gone — the
        // same job can have several simultaneous watchers (e.g. the downloads screen
        // reopened in another tab), and cancelling on the first one to leave would kill
        // the job out from under the others still watching it.
        const job = getJob(jobId);
        const remainingWatchers = removeWatcher(jobId);
        if (job && !TERMINAL_STATUSES.has(job.status) && remainingWatchers === 0) {
          cancelJob(jobId);
        }
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const send = (data: StreamEvent) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      };

      const interval = setInterval(() => {
        const job = getJob(jobId);
        if (!job) {
          send({ status: "error", message: "Trabajo no encontrado.", percent: null, error: "not_found" });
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
          pageTitle: job.pageTitle,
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
