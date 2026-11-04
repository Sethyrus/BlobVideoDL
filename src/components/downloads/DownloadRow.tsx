"use client";

import { useState } from "react";
import { useDownloads } from "@/context/downloads-context";
import { useSettings } from "@/context/settings-context";
import { openFile, showInFolder } from "@/lib/desktop";
import { formatBytes, formatDuration, hostOf, qualityLabel } from "@/lib/format";
import type { DownloadEntry } from "@/lib/types";
import { Button } from "@/components/shared/Button";
import { ErrorDetail } from "@/components/shared/ErrorDetail";
import { Icon } from "@/components/shared/Icon";
import { MediaRow } from "@/components/shared/MediaRow";
import { ProgressBar } from "@/components/shared/ProgressBar";
import styles from "./DownloadRow.module.css";

function hasOwnName(entry: DownloadEntry): boolean {
  return !!(entry.fileName || entry.preferredName);
}

function titleOf(entry: DownloadEntry): string {
  if (entry.fileName) return entry.fileName;
  if (entry.preferredName) return `${entry.preferredName}.mp4`;
  return `Vídeo de ${hostOf(entry.sourceUrl)}`;
}

function subtitleOf(entry: DownloadEntry): string {
  const { candidate } = entry;
  return [
    qualityLabel(candidate),
    formatDuration(candidate.durationSeconds),
    candidate.bytes !== null ? formatBytes(candidate.bytes) : null,
    // Without a file name the title is already "Vídeo de <host>"; don't repeat it.
    hasOwnName(entry) ? hostOf(entry.sourceUrl) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function DownloadRow({ entry }: { entry: DownloadEntry }) {
  const { cancelEntry, dismissEntry, retryEntry } = useDownloads();
  const { isElectron } = useSettings();
  // Result of the last "Abrir"/"Mostrar" attempt (e.g. the file was moved or deleted).
  const [notice, setNotice] = useState<string | null>(null);

  const active = entry.status === "queued" || entry.status === "downloading";
  const canOpen = isElectron && entry.status === "done" && !!entry.savedPath;

  async function run(action: (path: string) => Promise<string | null>) {
    setNotice(entry.savedPath ? await action(entry.savedPath) : null);
  }

  let body;
  if (active) {
    body = (
      <div className={styles.progress}>
        <ProgressBar percent={entry.percent} label={`Progreso de ${titleOf(entry)}`} />
        <span className={styles.note}>{entry.message}</span>
      </div>
    );
  } else if (entry.status === "done") {
    body = notice ? (
      <span className={`${styles.status} ${styles.error}`}>
        <Icon name="alert" size={14} />
        <span>{notice}</span>
      </span>
    ) : (
      <span className={`${styles.status} ${styles.success}`} title={entry.savedPath}>
        <Icon name="check" size={14} />
        <span>{entry.message}</span>
      </span>
    );
  } else if (entry.status === "error") {
    body = (
      <>
        <span className={`${styles.status} ${styles.error}`}>
          <Icon name="alert" size={14} />
          <span>{entry.message}</span>
        </span>
        <ErrorDetail detail={entry.errorDetail} />
      </>
    );
  } else {
    body = <span className={styles.status}>{entry.message}</span>;
  }

  return (
    <MediaRow
      thumbnail={entry.candidate.thumbnailDataUrl}
      fallbackLabel={entry.candidate.kind.toUpperCase()}
      title={titleOf(entry)}
      subtitle={subtitleOf(entry)}
      body={body}
      actions={
        active ? (
          <Button onClick={() => cancelEntry(entry)} disabled={entry.status === "downloading" && !entry.jobId}>
            Cancelar
          </Button>
        ) : (
          <>
            {canOpen && (
              <>
                <Button size="sm" icon="open" onClick={() => run(openFile)}>
                  Abrir
                </Button>
                <Button size="sm" icon="folder" onClick={() => run(showInFolder)}>
                  Mostrar
                </Button>
              </>
            )}
            {(entry.status === "error" || entry.status === "cancelled") && (
              <Button size="sm" icon="retry" onClick={() => retryEntry(entry)}>
                Reintentar
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              icon="close"
              aria-label="Quitar de la lista"
              title="Quitar de la lista (no borra el archivo)"
              onClick={() => dismissEntry(entry)}
            />
          </>
        )
      }
    />
  );
}
