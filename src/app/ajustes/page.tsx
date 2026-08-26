"use client";

import { useDownloads } from "@/context/downloads-context";
import { SettingsField } from "@/components/settings/SettingsField";

export default function AjustesPage() {
  const { maxConcurrent, setMaxConcurrent, isElectron, outputDir, chooseOutputDir } = useDownloads();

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
    </main>
  );
}
