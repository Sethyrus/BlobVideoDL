import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { createJob } from "@/lib/jobs";
import { isSniffEngine } from "@/lib/contracts";
import { runAnalyzeJob } from "@/lib/runner/analyze";
import { analyzeLimiter, MAX_CONCURRENT_ANALYSES } from "@/lib/runner/limits";

export const runtime = "nodejs";
export const maxDuration = 600;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const pageUrl = typeof body?.url === "string" ? body.url.trim() : "";
  const interactive = body?.interactive === true;
  const executablePath = typeof body?.executablePath === "string" ? body.executablePath.trim() || undefined : undefined;
  const incognito = body?.incognito === true;
  const userAgent = typeof body?.userAgent === "string" ? body.userAgent.trim() || undefined : undefined;
  // Optional override of the sniffing engine (default: Playwright for unattended runs, the
  // Network-only CDP engine for manual mode). Not exposed in the UI — for testing/diagnosis.
  const engine = isSniffEngine(body?.engine) ? body.engine : undefined;

  if (!pageUrl) {
    return Response.json({ error: 'Falta el campo "url".' }, { status: 400 });
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(pageUrl);
  } catch {
    return Response.json({ error: "La URL no es válida." }, { status: 400 });
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return Response.json({ error: "Solo se admiten URLs http/https." }, { status: 400 });
  }

  if (!analyzeLimiter.tryAcquire()) {
    return Response.json(
      { error: `Hay ${MAX_CONCURRENT_ANALYSES} análisis en curso. Espera a que termine uno antes de lanzar otro.` },
      { status: 429 }
    );
  }
  try {
    const jobId = crypto.randomUUID();
    createJob(jobId, "analyze");
    void runAnalyzeJob(jobId, pageUrl, interactive, { executablePath, incognito, userAgent, engine }).finally(() =>
      analyzeLimiter.release()
    );

    return Response.json({ jobId }, { status: 202 });
  } catch (err) {
    analyzeLimiter.release();
    throw err;
  }
}
