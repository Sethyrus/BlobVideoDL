"use client";

import { useEffect, useState } from "react";
import { useDownloads } from "@/context/downloads-context";
import type { MediaCandidate } from "@/context/downloads-context";
import { AnalyzeForm } from "@/components/analyze/AnalyzeForm";
import { ResultsList } from "@/components/analyze/ResultsList";
import { ProgressBar } from "@/components/shared/ProgressBar";
import { ErrorDetail } from "@/components/shared/ErrorDetail";

type AnalyzePhase =
  | { kind: "idle" }
  | { kind: "analyzing"; message: string; percent: number | null; jobId: string; interactive: boolean }
  | { kind: "results"; candidates: MediaCandidate[]; discarded: number; sourceUrl: string }
  | { kind: "error"; message: string; detail?: string };

interface StreamEvent {
  status: string;
  message: string;
  percent: number | null;
  error?: string;
  errorDetail?: string;
  candidates?: MediaCandidate[];
  discardedCount?: number;
}

function formatElapsed(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function errorDetailOf(err: unknown): string | undefined {
  const detail = err instanceof Error ? (err as Error & { detail?: unknown }).detail : undefined;
  return typeof detail === "string" ? detail : undefined;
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

export default function Home() {
  const [url, setUrl] = useState("");
  const [analyzePhase, setAnalyzePhase] = useState<AnalyzePhase>({ kind: "idle" });
  const [manualMode, setManualMode] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const {
    enqueueDownload,
    isCandidateActive,
    isElectron,
    outputDir,
    chooseOutputDir,
    browserExecutablePath,
    browserIncognito,
    browserUserAgent,
  } = useDownloads();

  // Manual mode can leave the window open for minutes while the user interacts with
  // it themselves — this gives the web UI a heartbeat so it doesn't look frozen.
  const analyzingJobId = analyzePhase.kind === "analyzing" ? analyzePhase.jobId : null;
  const analyzingInteractive = analyzePhase.kind === "analyzing" ? analyzePhase.interactive : false;
  useEffect(() => {
    if (!analyzingJobId || !analyzingInteractive) {
      setElapsedSec(0);
      return;
    }
    setElapsedSec(0);
    const interval = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(interval);
  }, [analyzingJobId, analyzingInteractive]);

  async function runAnalyze(pageUrl: string, interactive: boolean) {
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
      setAnalyzePhase({ kind: "analyzing", message: "Enviando…", percent: null, jobId, interactive });

      let candidates: MediaCandidate[] = [];
      let discarded = 0;
      await watchJob(jobId, (data) => {
        if (data.status === "done") {
          candidates = data.candidates ?? [];
          discarded = data.discardedCount ?? 0;
        }
        setAnalyzePhase({
          kind: "analyzing",
          message: data.message,
          percent: data.percent,
          jobId,
          interactive,
        });
      });

      setAnalyzePhase({ kind: "results", candidates, discarded, sourceUrl: pageUrl });
    } catch (err) {
      setAnalyzePhase({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
        detail: errorDetailOf(err),
      });
    }
  }

  async function handleAnalyze(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    await runAnalyze(url, manualMode);
  }

  async function handleCancelAnalyze() {
    if (analyzePhase.kind !== "analyzing") return;
    try {
      await fetch(`/api/download/${analyzePhase.jobId}/cancel`, { method: "POST" });
    } catch {
      // the SSE stream will still report whatever the job ends up doing
    }
  }

  const analyzing = analyzePhase.kind === "analyzing";
  const analyzeProgress =
    analyzePhase.kind === "analyzing" ? { message: analyzePhase.message, percent: analyzePhase.percent } : null;

  return (
    <main>
      <h1>Blob Video DL</h1>
      <p className="subtitle">
        Pega el enlace de la página que reproduce el vídeo y analizaremos qué hay disponible.
      </p>

      <AnalyzeForm
        url={url}
        onUrlChange={setUrl}
        manualMode={manualMode}
        onManualModeChange={setManualMode}
        disabled={analyzing}
        onSubmit={handleAnalyze}
      />
      {isElectron && (
        <div className="folder-row">
          <button type="button" className="secondary" onClick={chooseOutputDir}>
            Elegir carpeta
          </button>
          <span className="folder-path">{outputDir || "Se guardará donde elijas al pulsar Descargar."}</span>
        </div>
      )}

      {analyzeProgress && (
        <div className="progress">
          <ProgressBar percent={analyzeProgress.percent} />
          <p className="status">
            {analyzeProgress.message}
            {analyzingInteractive && ` (${formatElapsed(elapsedSec)})`}
          </p>
          <button type="button" className="secondary" onClick={handleCancelAnalyze}>
            Cancelar
          </button>
        </div>
      )}

      {analyzePhase.kind === "results" && (
        <>
          <ResultsList
            candidates={analyzePhase.candidates}
            discarded={analyzePhase.discarded}
            isCandidateActive={isCandidateActive}
            onDownload={(candidate) => enqueueDownload(candidate, analyzePhase.sourceUrl)}
          />
          {analyzePhase.candidates.length > 0 && (
            <button type="button" className="secondary" onClick={() => setAnalyzePhase({ kind: "idle" })}>
              Analizar otro enlace
            </button>
          )}
        </>
      )}

      {analyzePhase.kind === "error" && (
        <>
          <p className="status error">{analyzePhase.message}</p>
          <ErrorDetail detail={analyzePhase.detail} />
          <p className="status">
            Si el sitio necesita resolver un captcha o algún proceso específico para reproducir, activa
            el &quot;Modo manual&quot; e inicia el vídeo manualmente para detectarlo.
          </p>
        </>
      )}
    </main>
  );
}
