import { hostOf } from "./format";

const SEPARATOR_RE = /\s[-–—|·•]\s/;

const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Turns a page title into a good default file name: drops a trailing " - SiteName"
 * only when that suffix is recognisably the site's own name (so "Movie - Part 2" is
 * left alone), and falls back to the host when the page has no title.
 */
export function suggestName(pageTitle: string | undefined, pageUrl: string): string {
  const host = hostOf(pageUrl).replace(/^www\./, "");
  let title = (pageTitle ?? "").replace(/\s+/g, " ").trim();

  const parts = title.split(SEPARATOR_RE);
  if (parts.length > 1) {
    const last = alnum(parts[parts.length - 1]);
    if (last.length >= 3 && alnum(host).includes(last)) {
      title = parts.slice(0, -1).join(" - ").trim();
    }
  }
  return title || host;
}
