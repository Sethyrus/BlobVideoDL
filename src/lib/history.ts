import type { DownloadEntry } from "./types";

const STORAGE_KEY = "blobdl.history";
const MAX_ENTRIES = 100;

/** Only finished downloads are worth keeping across restarts. */
export function isPersistable(entry: DownloadEntry): boolean {
  return entry.status === "done" || entry.status === "error";
}

/** Reads the persisted download history — Electron's history.json, or localStorage in a plain browser. */
export async function loadHistory(): Promise<DownloadEntry[]> {
  try {
    if (window.electronAPI) {
      const list = await window.electronAPI.readHistory();
      return Array.isArray(list) ? (list as DownloadEntry[]) : [];
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? (list as DownloadEntry[]) : [];
  } catch {
    return [];
  }
}

export async function saveHistory(entries: DownloadEntry[]): Promise<void> {
  const list = entries.filter(isPersistable).slice(-MAX_ENTRIES);
  try {
    if (window.electronAPI) {
      await window.electronAPI.writeHistory(list);
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // History is a convenience; never let a storage failure break a download.
  }
}
