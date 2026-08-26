import type { ReactNode } from "react";
import type { MediaCandidate } from "@/context/downloads-context";
import { formatDuration } from "@/lib/format";

interface CandidateCardProps {
  candidate: MediaCandidate;
  sourceLine: string;
  extraMeta?: (string | null)[];
  /** Extra content rendered inside `.candidate-info`, after the source line (e.g. a progress bar). */
  infoExtra?: ReactNode;
  /** Trailing action slot, rendered as a sibling of `.candidate-info` (e.g. a Descargar/Cancelar button). */
  children: ReactNode;
}

/** Shared card shell for a media candidate — used by the analyze results list and the downloads list. */
export function CandidateCard({ candidate, sourceLine, extraMeta = [], infoExtra, children }: CandidateCardProps) {
  const dims = candidate.width && candidate.height ? `${candidate.width}×${candidate.height}` : null;
  const duration = formatDuration(candidate.durationSeconds);
  const meta = [candidate.kind.toUpperCase(), dims, duration, ...extraMeta].filter(Boolean);

  return (
    <li className="candidate">
      {candidate.thumbnailDataUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={candidate.thumbnailDataUrl} alt="" className="thumb" />
      ) : (
        <div className="thumb placeholder">{candidate.kind.toUpperCase()}</div>
      )}
      <div className="candidate-info">
        <span className="meta">{meta.join(" · ") || "Metadatos no disponibles"}</span>
        <span className="source">{sourceLine}</span>
        {infoExtra}
      </div>
      {children}
    </li>
  );
}
