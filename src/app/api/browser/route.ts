import { NextRequest } from "next/server";
import { resolveBrowserExecutable } from "@/lib/extract/browser-path";

export const runtime = "nodejs";

const KNOWN_BROWSERS: Array<[RegExp, string]> = [
  [/brave/i, "Brave"],
  [/msedge|microsoft edge/i, "Microsoft Edge"],
  [/vivaldi/i, "Vivaldi"],
  [/opera/i, "Opera"],
  [/\.local-browsers|ms-playwright|chromium/i, "Chromium (de desarrollo)"],
  [/chrome/i, "Google Chrome"],
];

/**
 * Tells Ajustes which browser the analysis will actually launch (same resolution the
 * sniffer uses), so a missing browser is visible before the first search fails.
 */
export async function GET(req: NextRequest) {
  const configured = req.nextUrl.searchParams.get("path") ?? undefined;
  try {
    const resolved = resolveBrowserExecutable(configured);
    const name = KNOWN_BROWSERS.find(([re]) => re.test(resolved))?.[1] ?? "Navegador personalizado";
    return Response.json({ ok: true, path: resolved, name });
  } catch (err) {
    return Response.json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}
