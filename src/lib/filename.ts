/**
 * Derives a human-readable .mp4 filename from a media URL. Shared by both output
 * modes (direct-save writes straight to this name; plain-browser mode uses it only
 * for the browser's Save-As dialog, since the temp file on disk is named generically).
 */
export function filenameFor(mediaUrl: string): string {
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
