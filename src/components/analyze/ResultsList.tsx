"use client";

import { useAnalyze } from "@/context/analyze-context";
import { useDownloads } from "@/context/downloads-context";
import { formatBytes, formatDuration, hostOf, qualityLabel } from "@/lib/format";
import type { MediaCandidate } from "@/lib/types";
import { Button } from "@/components/shared/Button";
import { MediaRow } from "@/components/shared/MediaRow";
import { RowList, Section } from "@/components/shared/Section";
import styles from "./ResultsList.module.css";

function subtitleOf(candidate: MediaCandidate): string {
  const dims = candidate.width && candidate.height ? `${candidate.width}×${candidate.height}` : null;
  return [
    dims,
    formatDuration(candidate.durationSeconds),
    candidate.bytes !== null ? formatBytes(candidate.bytes) : null,
    // The title already says the kind when there is no resolution to show.
    candidate.height ? candidate.kind.toUpperCase() : null,
    hostOf(candidate.mediaUrl),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ResultsList({
  candidates,
  discarded,
  sourceUrl,
}: {
  candidates: MediaCandidate[];
  discarded: number;
  sourceUrl: string;
}) {
  const { downloadName, setDownloadName, reset } = useAnalyze();
  const { enqueueDownload, isCandidateActive } = useDownloads();
  const count = candidates.length === 1 ? "1 vídeo encontrado" : `${candidates.length} vídeos encontrados`;
  const note = discarded > 0 ? `${count} · ${discarded} descartados por parecer publicidad` : count;

  return (
    <Section
      title="Resultado"
      note={note}
      actions={
        <Button variant="ghost" size="sm" onClick={reset}>
          Nueva búsqueda
        </Button>
      }
    >
      <label className={styles.name}>
        <span>Nombre del archivo</span>
        <input
          type="text"
          value={downloadName}
          onChange={(e) => setDownloadName(e.target.value)}
          placeholder="Se generará uno automáticamente"
          spellCheck={false}
        />
      </label>
      <RowList>
        {candidates.map((candidate) => {
          const active = isCandidateActive(candidate);
          return (
            <MediaRow
              key={candidate.id}
              thumbnail={candidate.thumbnailDataUrl}
              fallbackLabel={candidate.kind.toUpperCase()}
              title={qualityLabel(candidate)}
              subtitle={subtitleOf(candidate)}
              actions={
                <Button
                  variant="primary"
                  icon={active ? undefined : "download"}
                  disabled={active}
                  onClick={() => enqueueDownload(candidate, sourceUrl, downloadName.trim() || undefined)}
                >
                  {active ? "En curso" : "Descargar"}
                </Button>
              }
            />
          );
        })}
      </RowList>
    </Section>
  );
}
