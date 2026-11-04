"use client";

import { useDownloads } from "@/context/downloads-context";
import { Button } from "@/components/shared/Button";
import { RowList, Section } from "@/components/shared/Section";
import { DownloadRow } from "./DownloadRow";

export function DownloadsList() {
  const { downloads, activeCount, clearFinished } = useDownloads();
  if (downloads.length === 0) return null;

  // Running and queued first, in the order they were added; then the finished ones, newest first.
  const active = downloads.filter((d) => d.status === "queued" || d.status === "downloading");
  const finished = downloads
    .filter((d) => d.status !== "queued" && d.status !== "downloading")
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
  const note = activeCount > 0 ? (activeCount === 1 ? "1 en curso" : `${activeCount} en curso`) : undefined;

  return (
    <Section
      title="Descargas"
      note={note}
      actions={
        finished.length > 0 ? (
          <Button variant="ghost" size="sm" onClick={clearFinished}>
            Limpiar lista
          </Button>
        ) : undefined
      }
    >
      <RowList>
        {[...active, ...finished].map((entry) => (
          <DownloadRow key={entry.id} entry={entry} />
        ))}
      </RowList>
    </Section>
  );
}
