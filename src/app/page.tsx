"use client";

import { useState } from "react";

type Status = { kind: "idle" } | { kind: "working"; message: string } | { kind: "error"; message: string };

export default function Home() {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;

    setStatus({ kind: "working", message: "Abriendo la página y buscando el vídeo…" });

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

      setStatus({ kind: "working", message: "Descargando y empaquetando el archivo…" });

      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = "video.mp4";
      a.click();
      URL.revokeObjectURL(objectUrl);

      setStatus({ kind: "idle" });
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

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
          disabled={status.kind === "working"}
        />
        <button type="submit" disabled={status.kind === "working"}>
          Descargar
        </button>
      </form>
      {status.kind !== "idle" && (
        <p className={`status ${status.kind === "error" ? "error" : ""}`}>{status.message}</p>
      )}
    </main>
  );
}
