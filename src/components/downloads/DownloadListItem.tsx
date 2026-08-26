import { CandidateCard } from "@/components/shared/CandidateCard";
import { ProgressBar } from "@/components/shared/ProgressBar";
import { ErrorDetail } from "@/components/shared/ErrorDetail";
import type { DownloadEntry } from "@/context/downloads-context";

interface DownloadListItemProps {
  entry: DownloadEntry;
  onCancel: () => void;
  onDismiss: () => void;
}

export function DownloadListItem({ entry, onCancel, onDismiss }: DownloadListItemProps) {
  const active = entry.status === "queued" || entry.status === "downloading";

  return (
    <CandidateCard
      candidate={entry.candidate}
      sourceLine={`${new URL(entry.candidate.mediaUrl).host} — desde ${new URL(entry.sourceUrl).host}`}
      infoExtra={
        <>
          {active && (
            <div className="download-progress">
              <ProgressBar percent={entry.percent} />
              <span className="download-note">{entry.message}</span>
            </div>
          )}
          {entry.status === "done" && <p className="download-note success">{entry.message}</p>}
          {entry.status === "cancelled" && <p className="download-note">{entry.message}</p>}
          {entry.status === "error" && (
            <>
              <p className="download-note error">{entry.message}</p>
              <ErrorDetail detail={entry.errorDetail} />
            </>
          )}
        </>
      }
    >
      {active ? (
        <button
          type="button"
          className="secondary"
          onClick={onCancel}
          disabled={entry.status === "downloading" && !entry.jobId}
        >
          Cancelar
        </button>
      ) : (
        <button type="button" className="secondary" onClick={onDismiss}>
          ×
        </button>
      )}
    </CandidateCard>
  );
}
