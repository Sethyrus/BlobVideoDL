/** Types shared by the client contexts and components. */

export interface MediaCandidate {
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

export type DownloadStatus = "queued" | "downloading" | "done" | "error" | "cancelled";

export interface DownloadEntry {
  id: string;
  jobId: string | null;
  candidate: MediaCandidate;
  sourceUrl: string;
  /** Name (without folder) the user wants for the file; the server sanitizes it. */
  preferredName?: string;
  status: DownloadStatus;
  message: string;
  percent: number | null;
  savedPath?: string;
  fileName?: string;
  errorDetail?: string;
  /** Epoch ms when it reached a terminal status; used to order the finished list. */
  finishedAt?: number;
}

/** One SSE frame from `GET /api/download/[jobId]/stream`. */
export interface StreamEvent {
  status: string;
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
