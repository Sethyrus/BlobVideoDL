import type { MediaCandidate } from "./types";

const oneDecimal = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${twoDecimals.format(bytes / 1024 ** 3)} GB`;
  if (bytes >= 1024 ** 2) return `${oneDecimal.format(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** "1080p" when the height is known, otherwise the stream kind ("HLS", "MP4", "DASH"). */
export function qualityLabel(candidate: MediaCandidate): string {
  return candidate.height ? `${candidate.height}p` : candidate.kind.toUpperCase();
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Last two segments of a path ("Películas / 2026") — enough to recognise a folder in a small label. */
export function shortPath(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).slice(-2).join(" / ") || filePath;
}
