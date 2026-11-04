"use client";

import { useAnalyze } from "@/context/analyze-context";
import { Button } from "@/components/shared/Button";
import { ErrorDetail } from "@/components/shared/ErrorDetail";
import { Icon } from "@/components/shared/Icon";
import { ProgressBar } from "@/components/shared/ProgressBar";
import { ResultsList } from "./ResultsList";
import styles from "./AnalyzePanel.module.css";

function formatElapsed(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Whatever the current search is showing: progress, an error, or the results. */
export function AnalyzePanel() {
  const { phase, elapsedSec, manualMode, analyze, cancel } = useAnalyze();

  if (phase.kind === "analyzing") {
    return (
      <div className={styles.card}>
        <div className={styles.head}>
          <h2 className={styles.title}>
            {phase.interactive ? "Esperando en la ventana del navegador" : "Analizando la página"}
          </h2>
          {/* Outside the live region: a screen reader must not announce every second. */}
          {phase.interactive && phase.jobId && (
            <span className={styles.elapsed} aria-hidden="true">
              {formatElapsed(elapsedSec)}
            </span>
          )}
        </div>
        <p className={styles.message} role="status">
          {phase.message}
        </p>
        <ProgressBar percent={phase.percent} label="Progreso del análisis" />
        <div className={styles.actions}>
          <Button onClick={cancel} disabled={!phase.jobId}>
            Cancelar
          </Button>
        </div>
      </div>
    );
  }

  if (phase.kind === "error") {
    return (
      <div className={styles.card} role="alert">
        <p className={styles.errorMessage}>
          <Icon name="alert" /> {phase.message}
        </p>
        <ErrorDetail detail={phase.detail} />
        {!manualMode && (
          <div className={styles.retry}>
            <p className={styles.hint}>
              Si el sitio pide una verificación o hay que pulsar reproducir, prueba en modo manual.
            </p>
            <Button onClick={() => void analyze(true)}>Probar en modo manual</Button>
          </div>
        )}
      </div>
    );
  }

  if (phase.kind === "results") {
    if (phase.candidates.length === 0) return null;
    return <ResultsList candidates={phase.candidates} discarded={phase.discarded} sourceUrl={phase.sourceUrl} />;
  }

  return null;
}
