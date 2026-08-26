"use client";

import Link from "next/link";
import { useDownloads } from "@/context/downloads-context";
import { DownloadListItem } from "@/components/downloads/DownloadListItem";

export default function DescargasPage() {
  const { downloads, cancelEntry, dismissEntry } = useDownloads();

  return (
    <main>
      <h1>Descargas</h1>
      {downloads.length === 0 ? (
        <p className="status">
          No hay descargas en curso. <Link href="/">Analiza un enlace</Link> para empezar una.
        </p>
      ) : (
        <ul className="candidates">
          {downloads.map((entry) => (
            <DownloadListItem
              key={entry.id}
              entry={entry}
              onCancel={() => cancelEntry(entry)}
              onDismiss={() => dismissEntry(entry)}
            />
          ))}
        </ul>
      )}
    </main>
  );
}
