"use client";

import { useEffect, useState } from "react";

declare global {
  interface Window {
    electronAPI?: {
      isElectron: true;
      chooseDirectory: () => Promise<string | null>;
      getLastDirectory: () => Promise<string | null>;
    };
  }
}

type Status =
  | { kind: "idle" }
  | { kind: "working"; message: string; percent: number | null }
  | { kind: "error"; message: string };

async function triggerBrowserDownload(jobId: string) {
  const res = await fetch(`/api/download/${jobId}/file`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Error ${res.status}`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = "video.mp4";
  a.click();
  URL.revokeObjectURL(objectUrl);
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [outputDir, setOutputDir] = useState<string | null>(null);
  const [isElectron, setIsElectron] = useState(false);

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;

    setNotice(null);
    setStatus({ kind: "working", message: "Enviando…", percent: null });

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, outputDir }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }

      const { jobId: newJobId } = await res.json();
      setJobId(newJobId);
      await watchJob(newJobId);
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    } finally {
      setJobId(null);
    }
  }

  async function handleCancel() {
    if (!jobId) return;
    try {
      await fetch(`/api/download/${jobId}/cancel`, { method: "POST" });
    } catch {
      // the SSE stream will still report whatever the job ends up doing
    }
  }

  function watchJob(id: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const source = new EventSource(`/api/download/${id}/stream`);

      source.onmessage = async (event) => {
        const data = JSON.parse(event.data) as {
          status: string;
          message: string;
          percent: number | null;
          error?: string;
          savedPath?: string;
        };

        if (data.status === "error") {
          source.close();
          reject(new Error(data.error || data.message));
          return;
        }

        if (data.status === "cancelled") {
          source.close();
          setStatus({ kind: "idle" });
          setNotice("Descarga cancelada.");
          resolve();
          return;
        }

        setStatus({ kind: "working", message: data.message, percent: data.percent });

        if (data.status === "done") {
          source.close();
          try {
            if (data.savedPath) {
              setStatus({ kind: "idle" });
              setNotice(`Guardado en: ${data.savedPath}`);
            } else {
              setStatus({ kind: "working", message: "Guardando en el navegador…", percent: 100 });
              await triggerBrowserDownload(id);
              setStatus({ kind: "idle" });
            }
            resolve();
          } catch (err) {
            reject(err);
          }
        }
      };

      source.onerror = () => {
        source.close();
        reject(new Error("Se perdió la conexión con el servidor."));
      };
    });
  }

  const working = status.kind === "working";

  return (
    <main>
      <h1>Blob Video DL</h1>
      <p className="subtitle">
        Pega el enlace de la página que reproduce el vídeo (no la URL blob: en sí).
      </p>
      <form onSubmit={handleSubmit}>
        <input
          type="text"
          placeholder="https://ejemplo.com/e/abc123"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={working}
        />
        <button type="submit" disabled={working}>
          Descargar
        </button>
      </form>
      {isElectron && (
        <div className="folder-row">
          <button type="button" className="secondary" onClick={handleChooseDirectory} disabled={working}>
            Elegir carpeta
          </button>
          <span className="folder-path">{outputDir || "Se guardará donde elijas al pulsar Descargar."}</span>
        </div>
      )}
      {status.kind === "working" && (
        <div className="progress">
          <div className="progress-bar">
            <div
              className={`progress-fill ${status.percent === null ? "indeterminate" : ""}`}
              style={status.percent !== null ? { width: `${status.percent}%` } : undefined}
            />
          </div>
          <p className="status">{status.message}</p>
          <button type="button" className="secondary" onClick={handleCancel}>
            Cancelar
          </button>
        </div>
      )}
      {status.kind === "error" && <p className="status error">{status.message}</p>}
      {notice && <p className="status">{notice}</p>}
    </main>
  );
}
