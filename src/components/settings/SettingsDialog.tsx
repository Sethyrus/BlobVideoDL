"use client";

import { useEffect, useRef, useState } from "react";
import { MAX_CONCURRENT_LIMIT, useSettings } from "@/context/settings-context";
import { Button } from "@/components/shared/Button";
import { CommitInput } from "@/components/shared/CommitInput";
import { SettingsField, SettingsGroup } from "./SettingsField";
import styles from "./SettingsDialog.module.css";

type BrowserInfo = { ok: true; name: string; path: string } | { ok: false; error: string } | null;

/** Modal over the main screen — opening it never unmounts the search, so nothing is lost. */
export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const {
    isElectron,
    maxConcurrent,
    setMaxConcurrent,
    outputDir,
    hasCustomOutputDir,
    chooseOutputDir,
    resetOutputDir,
    browserExecutablePath,
    setBrowserExecutablePath,
    chooseBrowserExecutable,
    browserIncognito,
    setBrowserIncognito,
    browserUserAgent,
    setBrowserUserAgent,
  } = useSettings();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [browser, setBrowser] = useState<BrowserInfo>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Shows which browser a search would really launch, so a missing one is visible up front.
  useEffect(() => {
    if (!open) return;
    let stale = false;
    fetch(`/api/browser?path=${encodeURIComponent(browserExecutablePath)}`)
      .then((res) => res.json())
      .then((info: BrowserInfo) => !stale && setBrowser(info))
      .catch(() => !stale && setBrowser(null));
    return () => {
      stale = true;
    };
  }, [open, browserExecutablePath]);

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby="settings-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className={styles.content}>
        <h2 id="settings-title" className={styles.title}>
          Ajustes
        </h2>

        <SettingsGroup title="Descargas">
          {isElectron && (
            <SettingsField
              label="Carpeta de destino"
              hint={outputDir ?? "Cargando…"}
            >
              {hasCustomOutputDir && (
                <Button variant="ghost" size="sm" onClick={resetOutputDir}>
                  Usar Descargas
                </Button>
              )}
              <Button onClick={chooseOutputDir}>Cambiar…</Button>
            </SettingsField>
          )}
          <SettingsField label="Descargas simultáneas" hint="Las demás esperan en cola.">
            <select
              aria-label="Descargas simultáneas"
              value={maxConcurrent}
              onChange={(e) => setMaxConcurrent(Number(e.target.value))}
            >
              {Array.from({ length: MAX_CONCURRENT_LIMIT }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </SettingsField>
        </SettingsGroup>

        <SettingsGroup title="Navegador">
          <SettingsField
            label="Navegador para analizar"
            hint={
              browser === null ? (
                "Comprobando…"
              ) : browser.ok ? (
                <>
                  {browserExecutablePath ? "Personalizado" : "Detectado automáticamente"}: {browser.name}
                </>
              ) : (
                <span className={styles.error}>{browser.error}</span>
              )
            }
          >
            {browserExecutablePath && (
              <Button variant="ghost" size="sm" onClick={() => setBrowserExecutablePath("")}>
                Quitar
              </Button>
            )}
            {isElectron ? (
              <Button onClick={chooseBrowserExecutable}>Elegir…</Button>
            ) : (
              <CommitInput
                value={browserExecutablePath}
                onCommit={setBrowserExecutablePath}
                placeholder="Ruta del ejecutable (opcional)"
                aria-label="Ruta del navegador"
                className={styles.wideInput}
              />
            )}
          </SettingsField>
        </SettingsGroup>

        <details className={styles.advanced}>
          <summary>Avanzado</summary>
          <SettingsGroup title="Análisis">
            <SettingsField label="User-Agent" hint="Vacío para usar el predeterminado.">
              <CommitInput
                value={browserUserAgent}
                onCommit={setBrowserUserAgent}
                aria-label="User-Agent"
                className={styles.wideInput}
              />
            </SettingsField>
            <SettingsField label="Modo incógnito" hint="Abre el navegador sin cookies ni sesión.">
              <input
                type="checkbox"
                aria-label="Modo incógnito"
                checked={browserIncognito}
                onChange={(e) => setBrowserIncognito(e.target.checked)}
              />
            </SettingsField>
          </SettingsGroup>
        </details>

        <div className={styles.footer}>
          <Button variant="primary" onClick={onClose} autoFocus>
            Listo
          </Button>
        </div>
      </div>
    </dialog>
  );
}
