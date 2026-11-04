declare global {
  interface Window {
    electronAPI?: {
      isElectron: true;
      chooseDirectory: () => Promise<string | null>;
      chooseFile: (filters?: Array<{ name: string; extensions: string[] }>) => Promise<string | null>;
      getSetting: (key: string) => Promise<unknown>;
      setSetting: (key: string, value: unknown) => Promise<void>;
      getDefaultDownloadDir: () => Promise<string>;
      /** Resolves to null on success or a readable error message. */
      openPath: (target: string) => Promise<string | null>;
      showInFolder: (target: string) => Promise<string | null>;
      pathExists: (target: string) => Promise<boolean>;
      readHistory: () => Promise<unknown[]>;
      writeHistory: (entries: unknown[]) => Promise<void>;
    };
  }
}

export type SettingsKey =
  | "lastDirectory"
  | "maxConcurrentDownloads"
  | "browserExecutablePath"
  | "browserIncognito"
  | "browserUserAgent";

function storageKey(key: SettingsKey): string {
  return `blobdl.${key}`;
}

/** Reads a persisted setting — Electron's settings.json when available, localStorage otherwise. */
export async function getSetting<T>(key: SettingsKey, fallback: T): Promise<T> {
  if (window.electronAPI) {
    const value = await window.electronAPI.getSetting(key);
    return value === null || value === undefined ? fallback : (value as T);
  }
  const raw = localStorage.getItem(storageKey(key));
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function setSetting<T>(key: SettingsKey, value: T): Promise<void> {
  if (window.electronAPI) {
    await window.electronAPI.setSetting(key, value);
    return;
  }
  localStorage.setItem(storageKey(key), JSON.stringify(value));
}
