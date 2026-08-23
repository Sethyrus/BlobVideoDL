"use client";

import { useEffect, useState } from "react";

interface MediaCandidate {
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

declare global {
  interface Window {
    electronAPI?: {
      isElectron: true;
      chooseDirectory: () => Promise<string | null>;
      getLastDirectory: () => Promise<string | null>;
    };
  }
}

type Phase =
  | { kind: "idle" }
  | { kind: "analyzing"; message: string; percent: number | null; jobId: string; interactive: boolean }
  | { kind: "results"; candidates: MediaCandidate[]; discarded: number }
  | { kind: "downloading"; message: string; percent: number | null; jobId: string }
  | { kind: "error"; message: string; detail?: string; context: "analyze" | "download" };

interface StreamEvent {
  status: string;
  message: string;
  percent: number | null;
  error?: string;
  errorDetail?: string;
  savedPath?: string;
  fileName?: string;
  candidates?: MediaCandidate[];
  discardedCount?: number;
}

function formatElapsed(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, "0")} min` : `${s} s`;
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

export default function Home() {
  const [url, setUrl] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [notice, setNotice] = useState<{ message: string; tone: "neutral" | "success" } | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [outputDir, setOutputDir] = useState<string | null>(null);
  const [isElectron, setIsElectron] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!window.electronAPI) return;
    setIsElectron(true);
    window.electronAPI.getLastDirectory().then((dir) => {
      if (dir) setOutputDir(dir);
    });
  }, []);

  async function handleChooseDirectory() {
    const dir = await window.electronAPI?.chooseDirectory();
    if (dir) setOutputDir(dir);
  }

  // Manual mode can leave the window open for minutes while the user interacts with
  // it themselves — this gives the web UI a heartbeat so it doesn't look frozen.
  const analyzingJobId = phase.kind === "analyzing" ? phase.jobId : null;
  const analyzingInteractive = phase.kind === "analyzing" ? phase.interactive : false;
  useEffect(() => {
    if (!analyzingJobId || !analyzingInteractive) {
      setElapsedSec(0);
      return;
    }
    setElapsedSec(0);
    const interval = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(interval);
  }, [analyzingJobId, analyzingInteractive]);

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

  async function runAnalyze(pageUrl: string, interactive: boolean) {
    setNotice(null);
    setActiveJobId(null);

    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: pageUrl, interactive }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }

      const { jobId } = await res.json();
      setActiveJobId(jobId);
      setPhase({ kind: "analyzing", message: "Enviando…", percent: null, jobId, interactive });

      let candidates: MediaCandidate[] = [];
      let discarded = 0;
      await watchJob(jobId, (data) => {
        if (data.status === "done") {
          candidates = data.candidates ?? [];
          discarded = data.discardedCount ?? 0;
        }
        setPhase({
          kind: "analyzing",
          message: data.message,
          percent: data.percent,
          jobId,
          interactive,
        });
      });

      setPhase({ kind: "results", candidates, discarded });
    } catch (err) {
      setPhase({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
        detail: errorDetailOf(err),
        context: "analyze",
      });
    } finally {
      setActiveJobId(null);
    }
  }

  async function handleAnalyze(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    await runAnalyze(url, manualMode);
  }

  async function handleDownload(candidate: MediaCandidate) {
    setNotice(null);
    setActiveJobId(null);

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: candidate.mediaUrl, headers: candidate.headers, outputDir }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }

      const { jobId } = await res.json();
      setActiveJobId(jobId);
      let savedPath: string | undefined;
      let fileName: string | undefined;

      const finalStatus = await watchJob(jobId, (data) => {
        savedPath = data.savedPath;
        fileName = data.fileName;
        setPhase({ kind: "downloading", message: data.message, percent: data.percent, jobId });
      });

      if (finalStatus === "cancelled") {
        setPhase({ kind: "idle" });
        setNotice({ message: "Descarga cancelada.", tone: "neutral" });
        return;
      }

      setPhase({ kind: "idle" });
      if (savedPath) {
        setNotice({ message: `Guardado en: ${savedPath}`, tone: "success" });
      } else {
        setPhase({ kind: "downloading", message: "Guardando en el navegador…", percent: 100, jobId });
        await triggerBrowserDownload(jobId, fileName || "video.mp4");
        setPhase({ kind: "idle" });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPhase(
        message.includes("cancelada")
          ? { kind: "idle" }
          : { kind: "error", message, detail: errorDetailOf(err), context: "download" }
      );
      if (message.includes("cancelada")) setNotice({ message: "Descarga cancelada.", tone: "neutral" });
    } finally {
      setActiveJobId(null);
    }
  }

  async function handleCancel() {
    if (!activeJobId) return;
    try {
      await fetch(`/api/download/${activeJobId}/cancel`, { method: "POST" });
    } catch {
      // the SSE stream will still report whatever the job ends up doing
    }
  }

  const busy =
    phase.kind === "analyzing" || phase.kind === "downloading";
  const progress =
    phase.kind === "analyzing" || phase.kind === "downloading"
      ? { message: phase.message, percent: phase.percent }
      : null;

  return (
    <main>
      <h1>Blob Video DL</h1>
      <p className="subtitle">
        Pega el enlace de la página que reproduce el vídeo y analizaremos qué hay disponible.
      </p>
      <form onSubmit={handleAnalyze}>
        <input
          type="text"
          placeholder="https://ejemplo.com/e/abc123"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={busy}
        />
        <button type="submit" disabled={busy}>
          Analizar
        </button>
      </form>
      <div className="option-row">
        <label>
          <input
            type="checkbox"
            checked={manualMode}
            onChange={(e) => setManualMode(e.target.checked)}
            disabled={busy}
          />
          {" "}Modo manual - abre una ventana visible para mayor compatibilidad, resolver captchas, etc. El análisis continuará cuando se inicie la reproducción del vídeo.
        </label>
      </div>
      {isElectron && (
        <div className="folder-row">
          <button type="button" className="secondary" onClick={handleChooseDirectory} disabled={busy}>
            Elegir carpeta
          </button>
          <span className="folder-path">{outputDir || "Se guardará donde elijas al pulsar Descargar."}</span>
        </div>
      )}

      {progress && (
        <div className="progress">
          <div className="progress-bar">
            <div
              className={`progress-fill ${progress.percent === null ? "indeterminate" : ""}`}
              style={progress.percent !== null ? { width: `${progress.percent}%` } : undefined}
            />
          </div>
          <p className="status">
            {progress.message}
            {analyzingInteractive && ` (${formatElapsed(elapsedSec)})`}
          </p>
          <button type="button" className="secondary" onClick={handleCancel}>
            Cancelar
          </button>
        </div>
      )}

      {phase.kind === "results" && phase.candidates.length > 0 && (
        <>
          <p className="status">
            {phase.candidates.length === 1
              ? "Se encontró 1 medio:"
              : `Se encontraron ${phase.candidates.length} medios:`}
            {phase.discarded > 0 && ` (${phase.discarded} descartados por parecer publicidad)`}
          </p>
          <ul className="candidates">
            {phase.candidates.map((candidate) => {
              const dims = candidate.width && candidate.height ? `${candidate.width}×${candidate.height}` : null;
              const duration = formatDuration(candidate.durationSeconds);
              const meta = [
                candidate.kind.toUpperCase(),
                dims,
                duration,
                candidate.bytes !== null ? formatBytes(candidate.bytes) : null,
              ].filter(Boolean);
              return (
                <li key={candidate.id} className="candidate">
                  {candidate.thumbnailDataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={candidate.thumbnailDataUrl} alt="" className="thumb" />
                  ) : (
                    <div className="thumb placeholder">{candidate.kind.toUpperCase()}</div>
                  )}
                  <div className="candidate-info">
                    <span className="meta">{meta.join(" · ") || "Metadatos no disponibles"}</span>
                    <span className="source">{new URL(candidate.mediaUrl).host}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDownload(candidate)}
                    disabled={busy}
                  >
                    Descargar
                  </button>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            className="secondary"
            onClick={() => setPhase({ kind: "idle" })}
            disabled={busy}
          >
            Analizar otro enlace
          </button>
        </>
      )}

      {phase.kind === "error" && (
        <>
          <p className="status error">{phase.message}</p>
          {phase.detail && (
            <details className="error-detail">
              <summary>Ver detalles</summary>
              <pre>{phase.detail}</pre>
            </details>
          )}
          {phase.context === "analyze" && (
            <p className="status">
              Si el sitio necesita resolver un captcha o algún proceso específico para reproducir, activa
              el &quot;Modo manual&quot; e inicia el vídeo manualmente para detectarlo.
            </p>
          )}
        </>
      )}
      {notice && <p className={`status ${notice.tone === "success" ? "success" : ""}`}>{notice.message}</p>}
    </main>
  );
}
