import { getJob, cancelJob, addWatcher, removeWatcher, subscribeJob } from "@/lib/jobs";
import type { Job, JobStatus } from "@/lib/jobs";
import type { StreamEvent } from "@/lib/contracts";

const TERMINAL_STATUSES: ReadonlySet<JobStatus> = new Set(["done", "error", "cancelled"]);

export const runtime = "nodejs";

function toStreamEvent(job: Job): StreamEvent {
  return {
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
  };
}

/** Server-Sent Events feed of a job's progress until it reaches done/error/cancelled. */
export async function GET(req: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const encoder = new TextEncoder();
  // A client that disconnects before the job finishes cancels it, unless it opts out with
  // `?cancelOnDisconnect=0` — a second frontend on a flaky network would use that so a
  // dropped SSE socket doesn't kill an otherwise healthy download.
  const cancelOnDisconnect = new URL(req.url).searchParams.get("cancelOnDisconnect") !== "0";

  addWatcher(jobId);

  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let unsubscribe = () => {};
      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        req.signal.removeEventListener("abort", close);
        const job = getJob(jobId);
        const remainingWatchers = removeWatcher(jobId);
        // Only cancel once the *last* watcher is gone: the same job can have several
        // simultaneous watchers (e.g. the downloads screen reopened in another tab).
        if (cancelOnDisconnect && job && !TERMINAL_STATUSES.has(job.status) && remainingWatchers === 0) {
          cancelJob(jobId);
        }
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      cleanup = close;

      const send = (event: StreamEvent) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      const push = (job: Job | undefined) => {
        if (closed) return;
        if (!job) {
          send({ status: "error", message: "Trabajo no encontrado.", percent: null, error: "not_found" });
          close();
          return;
        }
        send(toStreamEvent(job));
        if (TERMINAL_STATUSES.has(job.status)) close();
      };

      unsubscribe = subscribeJob(jobId, push);
      // Push the current state immediately: the job may already have progressed (or
      // finished) between the POST that created it and this subscription.
      push(getJob(jobId));

      req.signal.addEventListener("abort", close);
    },
    cancel() {
      // The consumer went away (tab closed / navigated away) without an abort event.
      cleanup();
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
