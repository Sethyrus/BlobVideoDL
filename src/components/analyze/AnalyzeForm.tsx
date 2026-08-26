interface AnalyzeFormProps {
  url: string;
  onUrlChange: (value: string) => void;
  manualMode: boolean;
  onManualModeChange: (value: boolean) => void;
  disabled: boolean;
  onSubmit: (e: React.FormEvent) => void;
}

export function AnalyzeForm({
  url,
  onUrlChange,
  manualMode,
  onManualModeChange,
  disabled,
  onSubmit,
}: AnalyzeFormProps) {
  return (
    <>
      <form onSubmit={onSubmit}>
        <input
          type="text"
          placeholder="https://ejemplo.com/e/abc123"
          value={url}
          onChange={(e) => onUrlChange(e.target.value)}
          disabled={disabled}
        />
        <button type="submit" disabled={disabled}>
          Analizar
        </button>
      </form>
      <div className="option-row">
        <label>
          <input
            type="checkbox"
            checked={manualMode}
            onChange={(e) => onManualModeChange(e.target.checked)}
            disabled={disabled}
          />{" "}
          Modo manual - abre una ventana visible para mayor compatibilidad, resolver captchas, etc. El análisis
          continuará cuando se inicie la reproducción del vídeo.
        </label>
      </div>
    </>
  );
}
