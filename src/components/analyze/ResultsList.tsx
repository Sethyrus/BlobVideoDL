import { CandidateCard } from "@/components/shared/CandidateCard";
import { formatBytes } from "@/lib/format";
import type { MediaCandidate } from "@/context/downloads-context";

interface ResultsListProps {
  candidates: MediaCandidate[];
  discarded: number;
  isCandidateActive: (candidate: MediaCandidate) => boolean;
  onDownload: (candidate: MediaCandidate) => void;
}

export function ResultsList({ candidates, discarded, isCandidateActive, onDownload }: ResultsListProps) {
  if (candidates.length === 0) return null;

  return (
    <>
      <p className="status">
        {candidates.length === 1 ? "Se encontró 1 medio:" : `Se encontraron ${candidates.length} medios:`}
        {discarded > 0 && ` (${discarded} descartados por parecer publicidad)`}
      </p>
      <ul className="candidates">
        {candidates.map((candidate) => {
          const active = isCandidateActive(candidate);
          return (
            <CandidateCard
              key={candidate.id}
              candidate={candidate}
              sourceLine={new URL(candidate.mediaUrl).host}
              extraMeta={[candidate.bytes !== null ? formatBytes(candidate.bytes) : null]}
            >
              <button type="button" onClick={() => onDownload(candidate)} disabled={active}>
                {active ? "En cola / descargando…" : "Descargar"}
              </button>
            </CandidateCard>
          );
        })}
      </ul>
    </>
  );
}
