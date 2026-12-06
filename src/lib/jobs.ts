import type { JobKind, JobStatus, MediaCandidate } from "./contracts";

export type { JobKind, JobStatus } from "./contracts";

/** Same wire shape as MediaCandidate; the alias keeps job code reading naturally. */
export type JobCandidate = MediaCandidate;

export interface Job {
  id: string;
  kind: JobKind;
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
  /** Only set on analyze jobs once they reach `done` (see runner/analyze.ts). */
  candidates?: JobCandidate[];
  discardedCount?: number;
  /** Title of the analyzed page, when it had one — the UI proposes it as the file name. */
  pageTitle?: string;
  /** Display-only snapshot of what a download job is for, so /api/jobs can reconstruct a real card after a reload. */
  sourceUrl?: string;
  sourceCandidate?: JobCandidate;
}

/**
 * Persistence boundary for jobs. Today there is exactly one implementation (in memory, kept on
 * `globalThis` so it survives Next dev-mode HMR); having the interface means a durable store can
 * be swapped in without touching callers. Abort controllers, timers and watcher counts are
 * runtime handles, not persisted state, so they stay outside this interface on purpose.
 */
export interface JobStore {
  create(id: string, job: Job): void;
  get(id: string): Job | undefined;
  list(): Job[];
  update(id: string, patch: Partial<Job>): void;
  delete(id: string): void;
}

function createInMemoryJobStore(): JobStore {
  const jobs = new Map<string, Job>();
  return {
    create(id, job) {
      jobs.set(id, job);
    },
    get(id) {
      return jobs.get(id);
    },
    list() {
      return Array.from(jobs.values());
    },
    update(id, patch) {
      const job = jobs.get(id);
      if (job) Object.assign(job, patch);
    },
    delete(id) {
      jobs.delete(id);
    },
  };
}

/** Explicit surface Electron's main process may use, instead of reaching into the maps. */
export interface JobsBridge {
  /** Aborts every in-flight job (extraction/download). Returns how many were asked to stop. */
  cancelAll(): number;
  /** Download jobs (not analyze) that haven't reached a terminal status yet. */
  activeDownloads(): Array<{ id: string; status: JobStatus }>;
  /** Polls until every active download settles or `timeoutMs` elapses. */
  waitForDownloadsToSettle(timeoutMs: number): Promise<void>;
}

type GlobalJobs = typeof globalThis & {
  __blobdlJobStore?: JobStore;
  __blobdlTimers?: Map<string, NodeJS.Timeout>;
  __blobdlAbort?: Map<string, AbortController>;
  __blobdlWatchers?: Map<string, number>;
  __blobdlJobListeners?: Map<string, Set<JobListener>>;
  __blobdlJobsBridge?: JobsBridge;
};

// Survive Next.js dev-mode HMR module reloads, same pattern as caching a Prisma client.
const globalForJobs = globalThis as GlobalJobs;
const store: JobStore = globalForJobs.__blobdlJobStore ?? createInMemoryJobStore();
globalForJobs.__blobdlJobStore = store;
const cleanupTimers = globalForJobs.__blobdlTimers ?? new Map<string, NodeJS.Timeout>();
globalForJobs.__blobdlTimers = cleanupTimers;
const abortControllers = globalForJobs.__blobdlAbort ?? new Map<string, AbortController>();
globalForJobs.__blobdlAbort = abortControllers;
// Ref-counts how many SSE streams are currently watching each job, so a job with
// several simultaneous watchers (e.g. the downloads screen reopened in another tab)
// only gets cancelled once the *last* one disconnects, not the first.
const watcherCounts = globalForJobs.__blobdlWatchers ?? new Map<string, number>();
globalForJobs.__blobdlWatchers = watcherCounts;
// Change notifications for SSE streams: createJob/updateJob/deleteJob notify, and the
// stream route pushes the new state instead of polling the store every 400ms.
type JobListener = (job: Job | undefined) => void;
const jobListeners = globalForJobs.__blobdlJobListeners ?? new Map<string, Set<JobListener>>();
globalForJobs.__blobdlJobListeners = jobListeners;

// Safety net for a client that starts a job and then never fetches the result
// (closed tab, crashed browser, ...) — don't leak temp files/jobs forever.
const ORPHAN_CLEANUP_MS = 30 * 60 * 1000;

export function createJob(id: string, kind: JobKind): Job {
  const job: Job = {
    id,
    kind,
    status: "opening",
    // Generic placeholder — both analyze and download jobs overwrite this with a
    // specific message within their first tick; a download job never opens a browser.
    message: "Preparando…",
    percent: null,
    createdAt: Date.now(),
  };
  store.create(id, job);
  notifyJob(id);
  return job;
}

export function getJob(id: string): Job | undefined {
  return store.get(id);
}

export function listJobs(): Job[] {
  return store.list();
}

export function updateJob(id: string, patch: Partial<Job>): void {
  store.update(id, patch);
  notifyJob(id);
}

export function deleteJob(id: string): void {
  store.delete(id);
  abortControllers.delete(id);
  const timer = cleanupTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    cleanupTimers.delete(id);
  }
  notifyJob(id);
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

export function addWatcher(id: string): void {
  watcherCounts.set(id, (watcherCounts.get(id) ?? 0) + 1);
}

/** Returns the remaining watcher count after decrementing. */
export function removeWatcher(id: string): number {
  const remaining = Math.max(0, (watcherCounts.get(id) ?? 1) - 1);
  if (remaining === 0) {
    watcherCounts.delete(id);
  } else {
    watcherCounts.set(id, remaining);
  }
  return remaining;
}

function notifyJob(id: string): void {
  const listeners = jobListeners.get(id);
  if (!listeners) return;
  const job = store.get(id);
  for (const listener of listeners) {
    try {
      listener(job);
    } catch {
      // a watcher must never break the job itself
    }
  }
}

/** Subscribes to a job's changes; returns the unsubscribe function. */
export function subscribeJob(id: string, listener: JobListener): () => void {
  let listeners = jobListeners.get(id);
  if (!listeners) {
    listeners = new Set();
    jobListeners.set(id, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) jobListeners.delete(id);
  };
}

const TERMINAL_STATUSES: ReadonlySet<JobStatus> = new Set(["done", "error", "cancelled"]);

function cancelAll(): number {
  let cancelled = 0;
  for (const controller of abortControllers.values()) {
    try {
      controller.abort();
      cancelled++;
    } catch {
      // best effort
    }
  }
  return cancelled;
}

function activeDownloads(): Array<{ id: string; status: JobStatus }> {
  return store
    .list()
    .filter((job) => job.kind === "download" && !TERMINAL_STATUSES.has(job.status))
    .map((job) => ({ id: job.id, status: job.status }));
}

function waitForDownloadsToSettle(timeoutMs: number): Promise<void> {
  const start = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (activeDownloads().length === 0 || Date.now() - start > timeoutMs) {
        resolve();
        return;
      }
      setTimeout(check, 150);
    };
    check();
  });
}

const bridge: JobsBridge = { cancelAll, activeDownloads, waitForDownloadsToSettle };
globalForJobs.__blobdlJobsBridge = bridge;
