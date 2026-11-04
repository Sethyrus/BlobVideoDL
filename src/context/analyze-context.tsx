"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSettings } from "@/context/settings-context";
import { suggestName } from "@/lib/title";
import { errorDetailOf, isAbortError, watchJob } from "@/lib/watch-job";
import type { MediaCandidate } from "@/lib/types";

export type AnalyzePhase =
  | { kind: "idle" }
  | { kind: "analyzing"; message: string; percent: number | null; jobId: string; interactive: boolean }
  | { kind: "results"; candidates: MediaCandidate[]; discarded: number; sourceUrl: string }
  | { kind: "error"; message: string; detail?: string };

interface AnalyzeContextValue {
  url: string;
  setUrl: (value: string) => void;
  manualMode: boolean;
  setManualMode: (value: boolean) => void;
  phase: AnalyzePhase;
  /** Seconds since a manual-mode analysis started (a heartbeat while the user drives the window). */
  elapsedSec: number;
  /** File name proposed for the results, editable before downloading. */
  downloadName: string;
  setDownloadName: (value: string) => void;
  /** Starts a search. `forceManual` retries in manual mode (and switches the toggle on). */
  analyze: (forceManual?: boolean) => Promise<void>;
  cancel: () => Promise<void>;
  reset: () => void;
}

const AnalyzeContext = createContext<AnalyzeContextValue | null>(null);

/**
 * Owns the whole "search" flow (URL, mode, progress, results). It lives in the root layout,
 * so none of it is lost when a dialog opens or the window is resized — it only resets when the
 * user starts over.
 */
export function AnalyzeProvider({ children }: { children: ReactNode }) {
  const { browserExecutablePath, browserIncognito, browserUserAgent } = useSettings();
  const [url, setUrl] = useState("");
  const [manualMode, setManualMode] = useState(false);
  const [phase, setPhase] = useState<AnalyzePhase>({ kind: "idle" });
  const [elapsedSec, setElapsedSec] = useState(0);
  const [downloadName, setDownloadName] = useState("");
  // Aborts the SSE subscription of a superseded analysis so it can't overwrite a newer one.
  const watchAbort = useRef<AbortController | null>(null);

  const analyzingJobId = phase.kind === "analyzing" ? phase.jobId : null;
  const analyzingInteractive = phase.kind === "analyzing" ? phase.interactive : false;
  useEffect(() => {
    setElapsedSec(0);
    if (!analyzingJobId || !analyzingInteractive) return;
    const interval = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(interval);
  }, [analyzingJobId, analyzingInteractive]);

  const analyze = useCallback(async (forceManual?: boolean) => {
    const pageUrl = url.trim();
    if (!pageUrl) return;

    watchAbort.current?.abort();
    const controller = new AbortController();
    watchAbort.current = controller;
    const interactive = forceManual ?? manualMode;
    if (forceManual) setManualMode(true);

    setPhase({ kind: "analyzing", message: "Enviando…", percent: null, jobId: "", interactive });
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: pageUrl,
          interactive,
          executablePath: browserExecutablePath || undefined,
          incognito: browserIncognito,
          userAgent: browserUserAgent || undefined,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }

      const { jobId } = await res.json();
      let candidates: MediaCandidate[] = [];
      let discarded = 0;
      let pageTitle: string | undefined;
      const finalStatus = await watchJob(
        jobId,
        (data) => {
          if (data.status === "done") {
            candidates = data.candidates ?? [];
            discarded = data.discardedCount ?? 0;
            pageTitle = data.pageTitle;
          }
          setPhase({ kind: "analyzing", message: data.message, percent: data.percent, jobId, interactive });
        },
        controller.signal
      );

      if (finalStatus === "cancelled") {
        setPhase({ kind: "idle" });
        return;
      }
      setDownloadName(suggestName(pageTitle, pageUrl));
      setPhase({ kind: "results", candidates, discarded, sourceUrl: pageUrl });
    } catch (err) {
      if (isAbortError(err)) return;
      setPhase({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
        detail: errorDetailOf(err),
      });
    }
  }, [url, manualMode, browserExecutablePath, browserIncognito, browserUserAgent]);

  const cancel = useCallback(async () => {
    if (phase.kind !== "analyzing" || !phase.jobId) return;
    try {
      await fetch(`/api/download/${phase.jobId}/cancel`, { method: "POST" });
    } catch {
      // the SSE stream will still report whatever the job ends up doing
    }
  }, [phase]);

  const reset = useCallback(() => {
    watchAbort.current?.abort();
    setPhase({ kind: "idle" });
  }, []);

  const value = useMemo<AnalyzeContextValue>(
    () => ({
      url,
      setUrl,
      manualMode,
      setManualMode,
      phase,
      elapsedSec,
      downloadName,
      setDownloadName,
      analyze,
      cancel,
      reset,
    }),
    [url, manualMode, phase, elapsedSec, downloadName, analyze, cancel, reset]
  );

  return <AnalyzeContext.Provider value={value}>{children}</AnalyzeContext.Provider>;
}

export function useAnalyze(): AnalyzeContextValue {
  const ctx = useContext(AnalyzeContext);
  if (!ctx) throw new Error("useAnalyze must be used within an AnalyzeProvider");
  return ctx;
}
