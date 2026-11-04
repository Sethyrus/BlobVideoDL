"use client";

import { useDownloads } from "@/context/downloads-context";
import { SettingsField } from "@/components/settings/SettingsField";

export default function AjustesPage() {
  const {
    maxConcurrent,
    setMaxConcurrent,
    isElectron,
    outputDir,
    chooseOutputDir,
    browserExecutablePath,
    setBrowserExecutablePath,
    browserIncognito,
    setBrowserIncognito,
    browserUserAgent,
    setBrowserUserAgent,
    chooseBrowserExecutable,
  } = useDownloads();

  return (
    <main>
      <h1>Ajustes</h1>

      <SettingsField label="Descargas simultáneas máximas">
        <input
          type="number"
          min={1}
          max={10}
          value={maxConcurrent}
          onChange={(e) => setMaxConcurrent(Number(e.target.value))}
        />
      </SettingsField>

      {isElectron && (
        <SettingsField label="Carpeta de descarga por defecto">
          <div className="folder-row">
            <button type="button" className="secondary" onClick={chooseOutputDir}>
              Elegir carpeta
            </button>
            <span className="folder-path">{outputDir || "Sin elegir — se preguntará al descargar."}</span>
          </div>
        </SettingsField>
      )}

      <SettingsField label="Ejecutable del navegador (opcional)">
        <div className="folder-row">
          {isElectron ? (
            <button type="button" className="secondary" onClick={chooseBrowserExecutable}>
              Elegir ejecutable
            </button>
          ) : (
            <input
              type="text"
              placeholder="Ej: C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"
              value={browserExecutablePath}
              onChange={(e) => setBrowserExecutablePath(e.target.value)}
              style={{ flex: 1 }}
            />
          )}
          {isElectron && (
            <span className="folder-path">{browserExecutablePath || "Vacío — se detecta Chrome o Edge automáticamente."}</span>
          )}
        </div>
        {isElectron && browserExecutablePath && (
          <button type="button" className="secondary" onClick={() => setBrowserExecutablePath("")} style={{ marginTop: "0.5rem" }}>
            Limpiar
          </button>
        )}
      </SettingsField>

      <SettingsField label="User-Agent personalizado (opcional)">
        <input
          type="text"
          placeholder="Dejar vacío para usar el por defecto"
          value={browserUserAgent}
          onChange={(e) => setBrowserUserAgent(e.target.value)}
          style={{ width: "100%" }}
        />
      </SettingsField>

      <SettingsField label="Modo incógnito/privado">
        <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={browserIncognito}
            onChange={(e) => setBrowserIncognito(e.target.checked)}
          />
          Abrir siempre en modo incógnito
        </label>
      </SettingsField>
    </main>
  );
}
