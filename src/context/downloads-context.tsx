"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { getSetting, setSetting } from "@/lib/settings";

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
  status: DownloadStatus;
  message: string;
  percent: number | null;
  savedPath?: string;
  fileName?: string;
  errorDetail?: string;
}

interface StreamEvent {
  status: string;
  message: string;
  percent: number | null;
  error?: string;
  errorDetail?: string;
  savedPath?: string;
  fileName?: string;
}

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

const DEFAULT_MAX_CONCURRENT_DOWNLOADS = 3;
const TERMINAL_STATUSES = new Set<DownloadStatus>(["done", "error", "cancelled"]);

function clampMaxConcurrent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT_DOWNLOADS;
  return Math.max(1, Math.min(10, Math.floor(value)));
}

function errorDetailOf(err: unknown): string | undefined {
  const detail = err instanceof Error ? (err as Error & { detail?: unknown }).detail : undefined;
  return typeof detail === "string" ? detail : undefined;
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

/** Subscribes to a job's SSE stream and forwards every event to `onEvent`.
 *  Resolves with the job's final status ("done" or "cancelled"). */
function watchJob(id: string, onEvent: (data: StreamEvent) => void): Promise<"done" | "cancelled"> {
  return new Promise((resolve, reject) => {
    const source = new EventSource(`/api/download/${id}/stream`);

    source.onmessage = (event) => {
      const data = JSON.parse(event.data) as StreamEvent;

      if (data.status === "error") {
        source.close();
        reject(Object.assign(new Error(data.error || data.message), { detail: data.errorDetail }));
        return;
      }

      onEvent(data);

      if (data.status === "cancelled") {
        source.close();
        resolve("cancelled");
        return;
      }

      if (data.status === "done") {
        source.close();
        resolve("done");
      }
    };

    source.onerror = () => {
      source.close();
      reject(new Error("Se perdió la conexión con el servidor."));
    };
  });
}

interface DownloadsContextValue {
  downloads: DownloadEntry[];
  maxConcurrent: number;
  setMaxConcurrent: (value: number) => void;
  outputDir: string | null;
  isElectron: boolean;
  chooseOutputDir: () => Promise<void>;
  enqueueDownload: (candidate: MediaCandidate, sourceUrl: string) => void;
  isCandidateActive: (candidate: MediaCandidate) => boolean;
  cancelEntry: (entry: DownloadEntry) => Promise<void>;
  dismissEntry: (entry: DownloadEntry) => void;
  browserExecutablePath: string;
  setBrowserExecutablePath: (value: string) => void;
  browserIncognito: boolean;
  setBrowserIncognito: (value: boolean) => void;
  browserUserAgent: string;
  setBrowserUserAgent: (value: string) => void;
  chooseBrowserExecutable: () => Promise<void>;
}

const DownloadsContext = createContext<DownloadsContextValue | null>(null);

export function DownloadsProvider({ children }: { children: ReactNode }) {
  const [downloads, setDownloads] = useState<DownloadEntry[]>([]);
  const [maxConcurrent, setMaxConcurrentState] = useState(DEFAULT_MAX_CONCURRENT_DOWNLOADS);
  const [outputDir, setOutputDir] = useState<string | null>(null);
  const [isElectron, setIsElectron] = useState(false);
  const [browserExecutablePath, setBrowserExecutablePathState] = useState("");
  const [browserIncognito, setBrowserIncognitoState] = useState(false);
  const [browserUserAgent, setBrowserUserAgentState] = useState("");
  // Guards against re-promoting the same queued entry twice while its own async
  // startDownload() is still in flight but hasn't committed a status change yet.
  const promotionInFlight = useRef<Set<string>>(new Set());
  // Guards against opening a second EventSource for a job this provider is already
  // watching (e.g. a job reconstructed from /api/jobs that was also just started here).
  const watchedJobIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    setIsElectron(!!window.electronAPI);
    getSetting<string | null>("lastDirectory", null).then((dir) => {
      if (dir) setOutputDir(dir);
    });
    getSetting<number>("maxConcurrentDownloads", DEFAULT_MAX_CONCURRENT_DOWNLOADS).then((value) =>
      setMaxConcurrentState(clampMaxConcurrent(value))
    );
    getSetting<string>("browserExecutablePath", "").then(setBrowserExecutablePathState);
    getSetting<boolean>("browserIncognito", false).then(setBrowserIncognitoState);
    getSetting<string>("browserUserAgent", "").then(setBrowserUserAgentState);
  }, []);

  // Reconstructs "downloads in progress" after a reload or in a second tab — the server
  // keeps every job in src/lib/jobs.ts's Map regardless of which client is watching it.
  useEffect(() => {
    fetch("/api/jobs?kind=download")
      .then((res) => res.json())
      .then(({ jobs }: { jobs: JobSummary[] }) => {
        setDownloads((prev) => {
          const known = new Set(prev.map((d) => d.jobId).filter((id): id is string => id !== null));
          const reconstructed: DownloadEntry[] = jobs
            .filter((job) => !known.has(job.id) && job.candidate)
            .map((job) => ({
              id: crypto.randomUUID(),
              jobId: job.id,
              candidate: job.candidate as MediaCandidate,
              sourceUrl: job.sourceUrl ?? (job.candidate as MediaCandidate).mediaUrl,
              status: (TERMINAL_STATUSES.has(job.status as DownloadStatus)
                ? job.status
                : "downloading") as DownloadStatus,
              message: job.message,
              percent: job.percent,
              savedPath: job.savedPath,
              fileName: job.fileName,
              errorDetail: job.errorDetail,
            }));
          return reconstructed.length > 0 ? [...prev, ...reconstructed] : prev;
        });
      })
      .catch(() => {
        // Best effort — if this fails, the screen just starts empty, as it always did before.
      });
  }, []);

  async function watchDownload(entryId: string, jobId: string) {
    let savedPath: string | undefined;
    let fileName: string | undefined;

    try {
      const finalStatus = await watchJob(jobId, (data) => {
        savedPath = data.savedPath;
        fileName = data.fileName;
        setDownloads((prev) =>
          prev.map((d) => (d.id === entryId ? { ...d, message: data.message, percent: data.percent } : d))
        );
      });

      if (finalStatus === "cancelled") {
        setDownloads((prev) =>
          prev.map((d) => (d.id === entryId ? { ...d, status: "cancelled", message: "Descarga cancelada." } : d))
        );
        return;
      }

      if (savedPath) {
        setDownloads((prev) =>
          prev.map((d) => (d.id === entryId ? { ...d, status: "done", message: `Guardado en: ${savedPath}` } : d))
        );
      } else {
        setDownloads((prev) =>
          prev.map((d) => (d.id === entryId ? { ...d, message: "Guardando en el navegador…", percent: 100 } : d))
        );
        await triggerBrowserDownload(jobId, fileName || "video.mp4");
        setDownloads((prev) =>
          prev.map((d) => (d.id === entryId ? { ...d, status: "done", message: "Guardado en el navegador." } : d))
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setDownloads((prev) =>
        prev.map((d) =>
          d.id === entryId
            ? {
                ...d,
                status: message.includes("cancelada") ? "cancelled" : "error",
                message,
                errorDetail: errorDetailOf(err),
              }
            : d
        )
      );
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
        watchDownload(entry.id, entry.jobId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloads]);

  function isCandidateActive(candidate: MediaCandidate) {
    return downloads.some(
      (d) => d.candidate.mediaUrl === candidate.mediaUrl && (d.status === "queued" || d.status === "downloading")
    );
  }

  function enqueueDownload(candidate: MediaCandidate, sourceUrl: string) {
    if (isCandidateActive(candidate)) return;
    const id = crypto.randomUUID();
    setDownloads((prev) => [
      ...prev,
      { id, jobId: null, candidate, sourceUrl, status: "queued", message: "En cola…", percent: null },
    ]);
  }

  async function startDownload(entry: DownloadEntry) {
    setDownloads((prev) =>
      prev.map((d) => (d.id === entry.id ? { ...d, status: "downloading", message: "Iniciando…", percent: null } : d))
    );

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
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }

      const { jobId } = await res.json();
      setDownloads((prev) => prev.map((d) => (d.id === entry.id ? { ...d, jobId } : d)));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setDownloads((prev) =>
        prev.map((d) =>
          d.id === entry.id
            ? {
                ...d,
                status: message.includes("cancelada") ? "cancelled" : "error",
                message,
                errorDetail: errorDetailOf(err),
              }
            : d
        )
      );
      promotionInFlight.current.delete(entry.id);
    }
  }

  useEffect(() => {
    const activeCount = downloads.filter((d) => d.status === "downloading").length;
    const freeSlots = maxConcurrent - activeCount;
    if (freeSlots <= 0) return;

    const toPromote = downloads
      .filter((d) => d.status === "queued" && !promotionInFlight.current.has(d.id))
      .slice(0, freeSlots);

    for (const entry of toPromote) {
      promotionInFlight.current.add(entry.id);
      startDownload(entry);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloads, maxConcurrent]);

  async function cancelEntry(entry: DownloadEntry) {
    if (entry.status === "queued") {
      setDownloads((prev) =>
        prev.map((d) => (d.id === entry.id ? { ...d, status: "cancelled", message: "Cancelada (en cola)." } : d))
      );
      return;
    }
    if (!entry.jobId) return;
    try {
      await fetch(`/api/download/${entry.jobId}/cancel`, { method: "POST" });
    } catch {
      // watchDownload's stream will still report whatever the job ends up doing
    }
  }

  function dismissEntry(entry: DownloadEntry) {
    setDownloads((prev) => prev.filter((d) => d.id !== entry.id));
  }

  async function chooseOutputDir() {
    // choose-directory already persists lastDirectory server-side (electron/main.js).
    const dir = await window.electronAPI?.chooseDirectory();
    if (dir) setOutputDir(dir);
  }

  function setMaxConcurrent(value: number) {
    const clamped = clampMaxConcurrent(value);
    setMaxConcurrentState(clamped);
    setSetting("maxConcurrentDownloads", clamped);
  }

  function setBrowserExecutablePath(value: string) {
    setBrowserExecutablePathState(value);
    setSetting("browserExecutablePath", value);
  }

  function setBrowserIncognito(value: boolean) {
    setBrowserIncognitoState(value);
    setSetting("browserIncognito", value);
  }

  function setBrowserUserAgent(value: string) {
    setBrowserUserAgentState(value);
    setSetting("browserUserAgent", value);
  }

  async function chooseBrowserExecutable() {
    const file = await window.electronAPI?.chooseFile([
      { name: "Executables", extensions: ["exe", "app"] },
      { name: "All Files", extensions: ["*"] },
    ]);
    if (file) setBrowserExecutablePath(file);
  }

  return (
    <DownloadsContext.Provider
      value={{
        downloads,
        maxConcurrent,
        setMaxConcurrent,
        outputDir,
        isElectron,
        chooseOutputDir,
        enqueueDownload,
        isCandidateActive,
        cancelEntry,
        dismissEntry,
        browserExecutablePath,
        setBrowserExecutablePath,
        browserIncognito,
        setBrowserIncognito,
        browserUserAgent,
        setBrowserUserAgent,
        chooseBrowserExecutable,
      }}
    >
      {children}
    </DownloadsContext.Provider>
  );
}

export function useDownloads(): DownloadsContextValue {
  const ctx = useContext(DownloadsContext);
  if (!ctx) throw new Error("useDownloads must be used within a DownloadsProvider");
  return ctx;
}
