"use client";

import { useState } from "react";
import { useAnalyze } from "@/context/analyze-context";
import { useSettings } from "@/context/settings-context";
import { shortPath } from "@/lib/format";
import { Button } from "@/components/shared/Button";
import { Icon } from "@/components/shared/Icon";
import { SettingsDialog } from "@/components/settings/SettingsDialog";
import styles from "./AppHeader.module.css";

/** Search bar plus the few global options that matter on every search. */
export function AppHeader() {
  const { url, setUrl, manualMode, setManualMode, phase, analyze } = useAnalyze();
  const { isElectron, outputDir, chooseOutputDir } = useSettings();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const analyzing = phase.kind === "analyzing";

  return (
    <header className={styles.header}>
      <form
        className={styles.search}
        onSubmit={(e) => {
          e.preventDefault();
          void analyze();
        }}
      >
        <input
          type="text"
          inputMode="url"
          className={styles.url}
          placeholder="Pega el enlace de la página con el vídeo"
          aria-label="Enlace de la página"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={analyzing}
          autoFocus
          spellCheck={false}
        />
        <Button type="submit" variant="primary" icon="search" disabled={analyzing || !url.trim()}>
          Buscar
        </Button>
      </form>

      <div className={styles.options}>
        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={manualMode}
            onChange={(e) => setManualMode(e.target.checked)}
            disabled={analyzing}
          />
          Modo manual
          <span
            className={styles.help}
            title="Abre una ventana del navegador para que resuelvas las verificaciones manualmente y/o pulses reproducir tú mismo. El análisis continuará al detectar el vídeo reproduciéndose."
          >
            <Icon name="info" size={14} />
          </span>
        </label>

        <span className={styles.spacer} />

        {isElectron && outputDir && (
          <Button variant="ghost" icon="folder" onClick={chooseOutputDir} title={`Guardar en: ${outputDir}\nClic para cambiar`}>
            <span className={styles.folderName}>{shortPath(outputDir)}</span>
          </Button>
        )}
        <Button variant="ghost" icon="settings" aria-label="Ajustes" title="Ajustes" onClick={() => setSettingsOpen(true)} />
      </div>

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </header>
  );
}
