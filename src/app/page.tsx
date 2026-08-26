"use client";

import { useEffect, useRef, useState } from "react";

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
      getMaxConcurrentDownloads: () => Promise<number | null>;
      setMaxConcurrentDownloads: (value: number) => Promise<void>;
    };
  }
}

type AnalyzePhase =
  | { kind: "idle" }
  | { kind: "analyzing"; message: string; percent: number | null; jobId: string; interactive: boolean }
  | { kind: "results"; candidates: MediaCandidate[]; discarded: number; sourceUrl: string }
  | { kind: "error"; message: string; detail?: string };

type DownloadStatus = "queued" | "downloading" | "done" | "error" | "cancelled";

interface DownloadEntry {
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
  candidates?: MediaCandidate[];
  discardedCount?: number;
}

const DEFAULT_MAX_CONCURRENT_DOWNLOADS = 3;
const MAX_CONCURRENT_STORAGE_KEY = "blobdl.maxConcurrentDownloads";

function clampMaxConcurrent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT_DOWNLOADS;
  return Math.max(1, Math.min(10, Math.floor(value)));
}

async function loadMaxConcurrentDownloads(): Promise<number> {
  if (window.electronAPI) {
    const stored = await window.electronAPI.getMaxConcurrentDownloads();
    return stored ? clampMaxConcurrent(stored) : DEFAULT_MAX_CONCURRENT_DOWNLOADS;
  }
  const raw = Number(localStorage.getItem(MAX_CONCURRENT_STORAGE_KEY));
  return raw ? clampMaxConcurrent(raw) : DEFAULT_MAX_CONCURRENT_DOWNLOADS;
}

function saveMaxConcurrentDownloads(value: number) {
  if (window.electronAPI) {
    window.electronAPI.setMaxConcurrentDownloads(value);
  } else {
    localStorage.setItem(MAX_CONCURRENT_STORAGE_KEY, String(value));
  }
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
  const [analyzePhase, setAnalyzePhase] = useState<AnalyzePhase>({ kind: "idle" });
  const [downloads, setDownloads] = useState<DownloadEntry[]>([]);
  const [maxConcurrent, setMaxConcurrent] = useState(DEFAULT_MAX_CONCURRENT_DOWNLOADS);
  const [outputDir, setOutputDir] = useState<string | null>(null);
  const [isElectron, setIsElectron] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const promotionInFlight = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!window.electronAPI) return;
    setIsElectron(true);
    window.electronAPI.getLastDirectory().then((dir) => {
      if (dir) setOutputDir(dir);
    });
  }, []);

  useEffect(() => {
    loadMaxConcurrentDownloads().then(setMaxConcurrent);
  }, []);

  async function handleChooseDirectory() {
    const dir = await window.electronAPI?.chooseDirectory();
    if (dir) setOutputDir(dir);
  }

  function handleMaxConcurrentChange(e: React.ChangeEvent<HTMLInputElement>) {
    const value = clampMaxConcurrent(Number(e.target.value));
    setMaxConcurrent(value);
    saveMaxConcurrentDownloads(value);
  }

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

    let savedPath: string | undefined;
    let fileName: string | undefined;

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: entry.candidate.mediaUrl, headers: entry.candidate.headers, outputDir }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }

      const { jobId } = await res.json();
      setDownloads((prev) => prev.map((d) => (d.id === entry.id ? { ...d, jobId } : d)));

      const finalStatus = await watchJob(jobId, (data) => {
        savedPath = data.savedPath;
        fileName = data.fileName;
        setDownloads((prev) =>
          prev.map((d) => (d.id === entry.id ? { ...d, message: data.message, percent: data.percent } : d))
        );
      });

      if (finalStatus === "cancelled") {
        setDownloads((prev) =>
          prev.map((d) => (d.id === entry.id ? { ...d, status: "cancelled", message: "Descarga cancelada." } : d))
        );
        return;
      }

      if (savedPath) {
        setDownloads((prev) =>
          prev.map((d) => (d.id === entry.id ? { ...d, status: "done", message: `Guardado en: ${savedPath}` } : d))
        );
      } else {
        setDownloads((prev) =>
          prev.map((d) => (d.id === entry.id ? { ...d, message: "Guardando en el navegador…", percent: 100 } : d))
        );
        await triggerBrowserDownload(jobId, fileName || "video.mp4");
        setDownloads((prev) =>
          prev.map((d) => (d.id === entry.id ? { ...d, status: "done", message: "Guardado en el navegador." } : d))
        );
      }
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
    } finally {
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

  async function handleCancelEntry(entry: DownloadEntry) {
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
      // watchJob's stream will still report whatever the job ends up doing
    }
  }

  function handleDismissEntry(entry: DownloadEntry) {
    setDownloads((prev) => prev.filter((d) => d.id !== entry.id));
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
  const analyzeProgress = analyzePhase.kind === "analyzing" ? { message: analyzePhase.message, percent: analyzePhase.percent } : null;

  return (
    <main>
      <h1>Blob Video DL</h1>
      <p className="subtitle">
        Pega el enlace de la página que reproduce el vídeo y analizaremos qué hay disponible.
      </p>

      <details className="settings-panel">
        <summary>⚙ Ajustes</summary>
        <div className="settings-body">
          <label htmlFor="max-concurrent">Descargas simultáneas máximas</label>
          <input
            id="max-concurrent"
            type="number"
            min={1}
            max={10}
            value={maxConcurrent}
            onChange={handleMaxConcurrentChange}
          />
        </div>
      </details>

      <form onSubmit={handleAnalyze}>
        <input
          type="text"
          placeholder="https://ejemplo.com/e/abc123"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={analyzing}
        />
        <button type="submit" disabled={analyzing}>
          Analizar
        </button>
      </form>
      <div className="option-row">
        <label>
          <input
            type="checkbox"
            checked={manualMode}
            onChange={(e) => setManualMode(e.target.checked)}
            disabled={analyzing}
          />
          {" "}Modo manual - abre una ventana visible para mayor compatibilidad, resolver captchas, etc. El análisis continuará cuando se inicie la reproducción del vídeo.
        </label>
      </div>
      {isElectron && (
        <div className="folder-row">
          <button type="button" className="secondary" onClick={handleChooseDirectory}>
            Elegir carpeta
          </button>
          <span className="folder-path">{outputDir || "Se guardará donde elijas al pulsar Descargar."}</span>
        </div>
      )}

      {downloads.length > 0 && (
        <>
          <p className="status">
            {downloads.length === 1 ? "1 descarga:" : `${downloads.length} descargas:`}
          </p>
          <ul className="candidates">
            {downloads.map((d) => {
              const dims =
                d.candidate.width && d.candidate.height ? `${d.candidate.width}×${d.candidate.height}` : null;
              const duration = formatDuration(d.candidate.durationSeconds);
              const meta = [d.candidate.kind.toUpperCase(), dims, duration].filter(Boolean);
              return (
                <li key={d.id} className="candidate">
                  {d.candidate.thumbnailDataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={d.candidate.thumbnailDataUrl} alt="" className="thumb" />
                  ) : (
                    <div className="thumb placeholder">{d.candidate.kind.toUpperCase()}</div>
                  )}
                  <div className="candidate-info">
                    <span className="meta">{meta.join(" · ") || "Metadatos no disponibles"}</span>
                    <span className="source">
                      {new URL(d.candidate.mediaUrl).host}
                      {" — desde "}
                      {new URL(d.sourceUrl).host}
                    </span>
                    {(d.status === "queued" || d.status === "downloading") && (
                      <div className="download-progress">
                        <div className="progress-bar">
                          <div
                            className={`progress-fill ${d.percent === null ? "indeterminate" : ""}`}
                            style={d.percent !== null ? { width: `${d.percent}%` } : undefined}
                          />
                        </div>
                        <span className="download-note">{d.message}</span>
                      </div>
                    )}
                    {d.status === "done" && <p className="download-note success">{d.message}</p>}
                    {d.status === "cancelled" && <p className="download-note">{d.message}</p>}
                    {d.status === "error" && (
                      <>
                        <p className="download-note error">{d.message}</p>
                        {d.errorDetail && (
                          <details className="error-detail">
                            <summary>Ver detalles</summary>
                            <pre>{d.errorDetail}</pre>
                          </details>
                        )}
                      </>
                    )}
                  </div>
                  {d.status === "queued" || d.status === "downloading" ? (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => handleCancelEntry(d)}
                      disabled={d.status === "downloading" && !d.jobId}
                    >
                      Cancelar
                    </button>
                  ) : (
                    <button type="button" className="secondary" onClick={() => handleDismissEntry(d)}>
                      ×
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {analyzeProgress && (
        <div className="progress">
          <div className="progress-bar">
            <div
              className={`progress-fill ${analyzeProgress.percent === null ? "indeterminate" : ""}`}
              style={analyzeProgress.percent !== null ? { width: `${analyzeProgress.percent}%` } : undefined}
            />
          </div>
          <p className="status">
            {analyzeProgress.message}
            {analyzingInteractive && ` (${formatElapsed(elapsedSec)})`}
          </p>
          <button type="button" className="secondary" onClick={handleCancelAnalyze}>
            Cancelar
          </button>
        </div>
      )}

      {analyzePhase.kind === "results" && analyzePhase.candidates.length > 0 && (
        <>
          <p className="status">
            {analyzePhase.candidates.length === 1
              ? "Se encontró 1 medio:"
              : `Se encontraron ${analyzePhase.candidates.length} medios:`}
            {analyzePhase.discarded > 0 && ` (${analyzePhase.discarded} descartados por parecer publicidad)`}
          </p>
          <ul className="candidates">
            {analyzePhase.candidates.map((candidate) => {
              const dims = candidate.width && candidate.height ? `${candidate.width}×${candidate.height}` : null;
              const duration = formatDuration(candidate.durationSeconds);
              const meta = [
                candidate.kind.toUpperCase(),
                dims,
                duration,
                candidate.bytes !== null ? formatBytes(candidate.bytes) : null,
              ].filter(Boolean);
              const active = isCandidateActive(candidate);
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
                    onClick={() => enqueueDownload(candidate, analyzePhase.sourceUrl)}
                    disabled={active}
                  >
                    {active ? "En cola / descargando…" : "Descargar"}
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" className="secondary" onClick={() => setAnalyzePhase({ kind: "idle" })}>
            Analizar otro enlace
          </button>
        </>
      )}

      {analyzePhase.kind === "error" && (
        <>
          <p className="status error">{analyzePhase.message}</p>
          {analyzePhase.detail && (
            <details className="error-detail">
              <summary>Ver detalles</summary>
              <pre>{analyzePhase.detail}</pre>
            </details>
          )}
          <p className="status">
            Si el sitio necesita resolver un captcha o algún proceso específico para reproducir, activa
            el &quot;Modo manual&quot; e inicia el vídeo manualmente para detectarlo.
          </p>
        </>
      )}
    </main>
  );
}
