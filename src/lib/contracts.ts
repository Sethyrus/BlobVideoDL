/**
 * Wire contract shared by the API routes and the client: the single source of truth for
 * every shape that crosses HTTP, plus small runtime guards so a malformed request fails
 * with a clear error instead of an `undefined` deep inside ffmpeg.
 *
 * Dependency-free on purpose: both the Node server and the browser bundle import it.
 */

export type MediaKind = "hls" | "mp4" | "dash";

/** Where an engine found a candidate. */
export type MediaSource = "network" | "body" | "page";

/** Which engine drives the browser (see extract/browser.ts). */
export type SniffEngine = "playwright" | "cdp";

/** A media URL exactly as an engine found it, before filtering/enrichment. */
export interface SniffedMedia {
  mediaUrl: string;
  /** Request headers the CDN token may be bound to (User-Agent/Referer/Cookie). */
  headers: Record<string, string>;
  kind: MediaKind;
  source: MediaSource;
}

/**
 * One selectable media, as it crosses the wire: the /api/analyze result and the object
 * the client posts back to /api/download. `kind` is authoritative downstream — ffmpeg's
 * HLS-only flags depend on it, not on the URL extension.
 */
export interface MediaCandidate {
  id: string;
  mediaUrl: string;
  headers: Record<string, string>;
  kind: MediaKind;
  bytes: number | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  thumbnailDataUrl: string | null;
}

export type JobKind = "analyze" | "download";

export type JobStatus = "opening" | "extracting" | "downloading" | "done" | "cancelled" | "error";

/** One job as returned by `GET /api/jobs` (reload / second-window reconstruction). */
export interface JobSummary {
  id: string;
  kind: JobKind;
  status: JobStatus;
  message: string;
  percent: number | null;
  createdAt: number;
  savedPath?: string;
  fileName?: string;
  error?: string;
  errorDetail?: string;
  sourceUrl?: string;
  /** Display-only snapshot of the candidate a download job is for. */
  candidate?: MediaCandidate;
}

/** One SSE frame from `GET /api/download/[jobId]/stream`. */
export interface StreamEvent {
  status: JobStatus;
  message: string;
  percent: number | null;
  error?: string;
  errorDetail?: string;
  savedPath?: string;
  fileName?: string;
  candidates?: MediaCandidate[];
  discardedCount?: number;
  pageTitle?: string;
}

export interface AnalyzeRequest {
  url: string;
  interactive?: boolean;
  executablePath?: string;
  incognito?: boolean;
  userAgent?: string;
  engine?: SniffEngine;
}

export interface DownloadRequest {
  url: string;
  /**
   * Authoritative media kind from the analyze result. Send it: without it ffmpeg falls
   * back to guessing from the URL and loses the HLS-only flags for extensionless
   * manifests (`/play/HD/<id>/<token>` served as application/vnd.apple.mpegurl).
   */
  kind?: MediaKind;
  headers?: Record<string, string>;
  outputDir?: string | null;
  sourceUrl?: string;
  /** Display-only snapshot for /api/jobs; never used to decide how to download. */
  candidate?: MediaCandidate;
  fileName?: string;
}

export interface JobStartedResponse {
  jobId: string;
}

export interface ApiError {
  error: string;
}

export function isMediaKind(value: unknown): value is MediaKind {
  return value === "hls" || value === "mp4" || value === "dash";
}

export function isSniffEngine(value: unknown): value is SniffEngine {
  return value === "playwright" || value === "cdp";
}

/** Keeps only string→string entries, so a malformed `headers` object can't reach ffmpeg. */
export function parseHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  );
}
