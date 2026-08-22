export type JobStatus = "opening" | "extracting" | "downloading" | "done" | "error";

export interface Job {
  id: string;
  status: JobStatus;
  message: string;
  percent: number | null;
  filePath?: string;
  error?: string;
  createdAt: number;
}

type JobStore = Map<string, Job>;

// Survive Next.js dev-mode HMR module reloads, same pattern as caching a Prisma client.
const globalForJobs = globalThis as unknown as { __blobdlJobs?: JobStore; __blobdlTimers?: Map<string, NodeJS.Timeout> };
const jobs: JobStore = globalForJobs.__blobdlJobs ?? new Map();
globalForJobs.__blobdlJobs = jobs;
const cleanupTimers = globalForJobs.__blobdlTimers ?? new Map();
globalForJobs.__blobdlTimers = cleanupTimers;

// Safety net for a client that starts a job and then never fetches the result
// (closed tab, crashed browser, ...) — don't leak temp files/jobs forever.
const ORPHAN_CLEANUP_MS = 30 * 60 * 1000;

export function createJob(id: string): Job {
  const job: Job = {
    id,
    status: "opening",
    message: "Abriendo el navegador…",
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
  const timer = cleanupTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    cleanupTimers.delete(id);
  }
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
