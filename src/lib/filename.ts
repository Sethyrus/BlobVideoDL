import { existsSync } from "node:fs";
import path from "node:path";

const MAX_BASE_LENGTH = 120;
// Device names Windows refuses as a file name, with or without extension.
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Turns free text (e.g. a page title the user may have edited) into a safe base name:
 * no path separators or characters Windows forbids, no control characters, no trailing
 * dots/spaces, no reserved device names, bounded length. Returns "" if nothing usable is left.
 */
export function sanitizeFileBase(input: string): string {
  let base = input
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\.mp4$/i, "")
    .trim();
  base = base.slice(0, MAX_BASE_LENGTH).replace(/[. ]+$/g, "").replace(/^\.+/, "");
  if (WINDOWS_RESERVED_RE.test(base)) base = `${base}_`;
  return base;
}

/**
 * Derives a human-readable .mp4 filename. Uses the user's preferred name when it is usable;
 * otherwise falls back to the media URL's last path segment plus a timestamp. Shared by both
 * output modes (direct-save writes straight to this name; plain-browser mode uses it only
 * for the browser's Save-As dialog, since the temp file on disk is named generically).
 */
export function filenameFor(mediaUrl: string, preferred?: string): string {
  const base = preferred ? sanitizeFileBase(preferred) : "";
  if (base) return `${base}.mp4`;

  let slug = "video";
  try {
    slug =
      new URL(mediaUrl).pathname
        .split("/")
        .filter(Boolean)
        .pop()
        ?.replace(/\.(m3u8|mp4|mpd)$/i, "")
        .replace(/[^a-zA-Z0-9_-]/g, "") || "video";
  } catch {
    // keep fallback
  }
  return `${slug}-${Date.now()}.mp4`;
}

/** `name.mp4` → `name (2).mp4`, `name (3).mp4`… until it doesn't collide inside `dir`. */
export function uniqueFileName(dir: string, fileName: string): string {
  if (!existsSync(path.join(dir, fileName))) return fileName;
  const ext = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!existsSync(path.join(dir, candidate))) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}
