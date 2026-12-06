/** Types shared by the client contexts and components. */

import type { MediaCandidate } from "./contracts";

export type { JobSummary, MediaCandidate, StreamEvent } from "./contracts";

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
