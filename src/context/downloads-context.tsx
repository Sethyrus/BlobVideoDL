"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSettings } from "@/context/settings-context";
import { isPersistable, loadHistory, saveHistory } from "@/lib/history";
import { errorDetailOf, watchJob } from "@/lib/watch-job";
import type { DownloadEntry, DownloadStatus, MediaCandidate } from "@/lib/types";

export type { DownloadEntry, DownloadStatus, MediaCandidate } from "@/lib/types";

interface JobSummary {
  id: string;
  kind: "analyze" | "download";
  status: string;
  message: string;
  percent: number | null;
  createdAt: number;
  savedPath?: string;
  fileName?: string;
  error?: string;
  errorDetail?: string;
  sourceUrl?: string;
  candidate?: MediaCandidate;
}

const TERMINAL_STATUSES = new Set<DownloadStatus>(["done", "error", "cancelled"]);

function isActive(entry: DownloadEntry): boolean {
  return entry.status === "queued" || entry.status === "downloading";
}

async function triggerBrowserDownload(jobId: string, filename: string) {
  const res = await fetch(`/api/download/${jobId}/file`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Error ${res.status}`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(objectUrl);
}

interface DownloadsContextValue {
  downloads: DownloadEntry[];
  activeCount: number;
  enqueueDownload: (candidate: MediaCandidate, sourceUrl: string, preferredName?: string) => void;
  isCandidateActive: (candidate: MediaCandidate) => boolean;
  cancelEntry: (entry: DownloadEntry) => Promise<void>;
  /** Removes the entry from the list (never deletes the downloaded file). */
  dismissEntry: (entry: DownloadEntry) => void;
  retryEntry: (entry: DownloadEntry) => void;
  /** Removes every finished/failed/cancelled entry. */
  clearFinished: () => void;
}

const DownloadsContext = createContext<DownloadsContextValue | null>(null);

export function DownloadsProvider({ children }: { children: ReactNode }) {
  const { ready: settingsReady, maxConcurrent, outputDir } = useSettings();
  const [downloads, setDownloads] = useState<DownloadEntry[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // Guards against re-promoting the same queued entry twice while its own async
  // startDownload() is still in flight but hasn't committed a status change yet.
  const promotionInFlight = useRef<Set<string>>(new Set());
  // Guards against opening a second EventSource for a job this provider is already
  // watching (e.g. a job reconstructed from /api/jobs that was also just started here).
  const watchedJobIds = useRef<Set<string>>(new Set());

  function patchEntry(id: string, patch: Partial<DownloadEntry>) {
    setDownloads((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  }

  function finishEntry(id: string, patch: Partial<DownloadEntry>) {
    patchEntry(id, { ...patch, finishedAt: Date.now() });
  }

  // Merges saved history and jobs the server still knows about (after a reload, or from a
  // second window). Both dedupe by jobId, so whichever lands first wins and nothing doubles.
  useEffect(() => {
    let cancelled = false;

    const history = loadHistory().then((saved) => {
      if (cancelled) return;
      setDownloads((prev) => {
        const known = new Set(prev.map((d) => d.jobId).filter((id): id is string => id !== null));
        const restored = saved.filter((d) => !d.jobId || !known.has(d.jobId));
        return restored.length > 0 ? [...restored, ...prev] : prev;
      });
    });

    const live = fetch("/api/jobs?kind=download")
      .then((res) => res.json())
      .then(({ jobs }: { jobs: JobSummary[] }) => {
        if (cancelled) return;
        setDownloads((prev) => {
          const known = new Set(prev.map((d) => d.jobId).filter((id): id is string => id !== null));
          const reconstructed: DownloadEntry[] = jobs
            .filter((job) => !known.has(job.id) && job.candidate)
            .map((job) => {
              const status = (TERMINAL_STATUSES.has(job.status as DownloadStatus)
                ? job.status
                : "downloading") as DownloadStatus;
              return {
                id: crypto.randomUUID(),
                jobId: job.id,
                candidate: job.candidate as MediaCandidate,
                sourceUrl: job.sourceUrl ?? (job.candidate as MediaCandidate).mediaUrl,
                status,
                message: status === "done" ? "Completada" : status === "cancelled" ? "Descarga cancelada." : job.message,
                percent: job.percent,
                savedPath: job.savedPath,
                fileName: job.fileName,
                errorDetail: job.errorDetail,
                finishedAt: TERMINAL_STATUSES.has(status) ? job.createdAt : undefined,
              };
            });
          return reconstructed.length > 0 ? [...prev, ...reconstructed] : prev;
        });
      })
      .catch(() => {
        // Best effort — if this fails, the list just starts from the saved history.
      });

    // Persisting must wait for the saved history to be merged in, or the first (empty)
    // render would overwrite it.
    Promise.allSettled([history, live]).then(() => !cancelled && setHistoryLoaded(true));
    return () => {
      cancelled = true;
    };
  }, []);

  const persistKey = downloads
    .filter(isPersistable)
    .map((d) => `${d.id}:${d.status}`)
    .join("|");
  useEffect(() => {
    if (!historyLoaded) return;
    void saveHistory(downloads);
    // Only re-save when the set of finished entries changes, not on every progress tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistKey, historyLoaded]);

  async function watchDownload(entryId: string, jobId: string) {
    let savedPath: string | undefined;
    let fileName: string | undefined;

    try {
      const finalStatus = await watchJob(jobId, (data) => {
        savedPath = data.savedPath;
        fileName = data.fileName;
        patchEntry(entryId, { message: data.message, percent: data.percent });
      });

      if (finalStatus === "cancelled") {
        finishEntry(entryId, { status: "cancelled", message: "Descarga cancelada." });
        return;
      }

      if (savedPath) {
        finishEntry(entryId, { status: "done", message: "Completada", percent: 100, savedPath, fileName });
      } else {
        patchEntry(entryId, { message: "Guardando en el navegador…", percent: 100 });
        await triggerBrowserDownload(jobId, fileName || "video.mp4");
        finishEntry(entryId, { status: "done", message: "Guardado en el navegador.", fileName });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      finishEntry(entryId, {
        status: message.includes("cancelada") ? "cancelled" : "error",
        message,
        errorDetail: errorDetailOf(err),
      });
    } finally {
      promotionInFlight.current.delete(entryId);
    }
  }

  // Single place that actually opens an EventSource for a job: fires for both a
  // freshly-started download (once its jobId lands in state) and a reconstructed one.
  useEffect(() => {
    for (const entry of downloads) {
      if (entry.jobId && !TERMINAL_STATUSES.has(entry.status) && !watchedJobIds.current.has(entry.jobId)) {
        watchedJobIds.current.add(entry.jobId);
        void watchDownload(entry.id, entry.jobId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloads]);

  async function startDownload(entry: DownloadEntry) {
    patchEntry(entry.id, { status: "downloading", message: "Iniciando…", percent: null });

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: entry.candidate.mediaUrl,
          headers: entry.candidate.headers,
          outputDir,
          sourceUrl: entry.sourceUrl,
          candidate: entry.candidate,
          fileName: entry.preferredName,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }

      const { jobId } = await res.json();
      patchEntry(entry.id, { jobId });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      finishEntry(entry.id, {
        status: message.includes("cancelada") ? "cancelled" : "error",
        message,
        errorDetail: errorDetailOf(err),
      });
      promotionInFlight.current.delete(entry.id);
    }
  }

  // Promotes queued entries into free slots. Waits for settings so an Electron download
  // never starts before its output folder is known (it would fall into the in-memory blob path).
  useEffect(() => {
    if (!settingsReady) return;
    const activeNow = downloads.filter((d) => d.status === "downloading").length;
    const freeSlots = maxConcurrent - activeNow;
    if (freeSlots <= 0) return;

    const toPromote = downloads
      .filter((d) => d.status === "queued" && !promotionInFlight.current.has(d.id))
      .slice(0, freeSlots);

    for (const entry of toPromote) {
      promotionInFlight.current.add(entry.id);
      void startDownload(entry);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloads, maxConcurrent, settingsReady]);

  const value = useMemo<DownloadsContextValue>(() => {
    const isCandidateActive = (candidate: MediaCandidate) =>
      downloads.some((d) => d.candidate.mediaUrl === candidate.mediaUrl && isActive(d));

    const enqueueDownload = (candidate: MediaCandidate, sourceUrl: string, preferredName?: string) => {
      if (isCandidateActive(candidate)) return;
      setDownloads((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          jobId: null,
          candidate,
          sourceUrl,
          preferredName,
          status: "queued",
          message: "En cola…",
          percent: null,
        },
      ]);
    };

    return {
      downloads,
      activeCount: downloads.filter(isActive).length,
      enqueueDownload,
      isCandidateActive,
      cancelEntry: async (entry) => {
        if (entry.status === "queued") {
          finishEntry(entry.id, { status: "cancelled", message: "Cancelada (en cola)." });
          return;
        }
        if (!entry.jobId) return;
        try {
          await fetch(`/api/download/${entry.jobId}/cancel`, { method: "POST" });
        } catch {
          // watchDownload's stream will still report whatever the job ends up doing
        }
      },
      dismissEntry: (entry) => setDownloads((prev) => prev.filter((d) => d.id !== entry.id)),
      retryEntry: (entry) => {
        setDownloads((prev) => prev.filter((d) => d.id !== entry.id));
        enqueueDownload(entry.candidate, entry.sourceUrl, entry.preferredName);
      },
      clearFinished: () => setDownloads((prev) => prev.filter(isActive)),
    };
    // finishEntry/patchEntry only close over setDownloads (stable).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloads]);

  return <DownloadsContext.Provider value={value}>{children}</DownloadsContext.Provider>;
}

export function useDownloads(): DownloadsContextValue {
  const ctx = useContext(DownloadsContext);
  if (!ctx) throw new Error("useDownloads must be used within a DownloadsProvider");
  return ctx;
}
