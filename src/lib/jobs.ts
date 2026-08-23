export type JobStatus = "opening" | "extracting" | "downloading" | "done" | "cancelled" | "error";

/** Shape of one selectable media in an analyze job's result (see api/analyze). */
export interface JobCandidate {
  id: string;
  mediaUrl: string;
  headers: Record<string, string>;
  kind: "hls" | "mp4" | "dash";
  bytes: number | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  thumbnailDataUrl: string | null;
}

export interface Job {
  id: string;
  status: JobStatus;
  message: string;
  percent: number | null;
  filePath?: string;
  /** Set instead of filePath when the job wrote directly to a user-chosen directory (see route.ts). */
  savedPath?: string;
  /** Human-readable filename for a plain-browser download's Save-As dialog (see src/lib/filename.ts). */
  fileName?: string;
  error?: string;
  /** Full technical detail behind `error` (e.g. ffmpeg's raw stderr) — shown collapsed in the UI. */
  errorDetail?: string;
  createdAt: number;
  /** Only set on analyze jobs once they reach `done` (see api/analyze/route.ts). */
  candidates?: JobCandidate[];
  discardedCount?: number;
}

type JobStore = Map<string, Job>;

// Survive Next.js dev-mode HMR module reloads, same pattern as caching a Prisma client.
const globalForJobs = globalThis as unknown as {
  __blobdlJobs?: JobStore;
  __blobdlTimers?: Map<string, NodeJS.Timeout>;
  __blobdlAbort?: Map<string, AbortController>;
};
const jobs: JobStore = globalForJobs.__blobdlJobs ?? new Map();
globalForJobs.__blobdlJobs = jobs;
const cleanupTimers = globalForJobs.__blobdlTimers ?? new Map();
globalForJobs.__blobdlTimers = cleanupTimers;
const abortControllers = globalForJobs.__blobdlAbort ?? new Map();
globalForJobs.__blobdlAbort = abortControllers;

// Safety net for a client that starts a job and then never fetches the result
// (closed tab, crashed browser, ...) — don't leak temp files/jobs forever.
const ORPHAN_CLEANUP_MS = 30 * 60 * 1000;

export function createJob(id: string): Job {
  const job: Job = {
    id,
    status: "opening",
    // Generic placeholder — both analyze and download jobs overwrite this with a
    // specific message within their first tick; a download job never opens a browser.
    message: "Preparando…",
    percent: null,
    createdAt: Date.now(),
  };
  jobs.set(id, job);
  return job;
}

export function getJob(id: string): Job | undefined {
  return jobs.get(id);
}

export function updateJob(id: string, patch: Partial<Job>): void {
  const job = jobs.get(id);
  if (!job) return;
  Object.assign(job, patch);
}

export function deleteJob(id: string): void {
  jobs.delete(id);
  abortControllers.delete(id);
  const timer = cleanupTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    cleanupTimers.delete(id);
  }
}

export function registerAbortController(id: string, controller: AbortController): void {
  abortControllers.set(id, controller);
}

/** Requests cancellation of a running job. The job itself resolves the abort asynchronously. */
export function cancelJob(id: string): boolean {
  const controller = abortControllers.get(id);
  if (!controller) return false;
  controller.abort();
  return true;
}

export function scheduleOrphanCleanup(id: string, onCleanup: () => void): void {
  const timer = setTimeout(() => {
    onCleanup();
    deleteJob(id);
  }, ORPHAN_CLEANUP_MS);
  cleanupTimers.set(id, timer);
}

export function cancelOrphanCleanup(id: string): void {
  const timer = cleanupTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    cleanupTimers.delete(id);
  }
}
