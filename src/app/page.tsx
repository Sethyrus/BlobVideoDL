"use client";

import { useState } from "react";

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;

    setStatus({ kind: "working", message: "Enviando…", percent: null });

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }

      const { jobId } = await res.json();
      await watchJob(jobId);
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  function watchJob(jobId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const source = new EventSource(`/api/download/${jobId}/stream`);

      source.onmessage = async (event) => {
        const data = JSON.parse(event.data) as {
          status: string;
          message: string;
          percent: number | null;
          error?: string;
        };

        if (data.status === "error") {
          source.close();
          reject(new Error(data.error || data.message));
          return;
        }

        setStatus({ kind: "working", message: data.message, percent: data.percent });

        if (data.status === "done") {
          source.close();
          try {
            setStatus({ kind: "working", message: "Guardando en el navegador…", percent: 100 });
            await triggerBrowserDownload(jobId);
            setStatus({ kind: "idle" });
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
      {status.kind === "working" && (
        <div className="progress">
          <div className="progress-bar">
            <div
              className={`progress-fill ${status.percent === null ? "indeterminate" : ""}`}
              style={status.percent !== null ? { width: `${status.percent}%` } : undefined}
            />
          </div>
          <p className="status">{status.message}</p>
        </div>
      )}
      {status.kind === "error" && <p className="status error">{status.message}</p>}
    </main>
  );
}
