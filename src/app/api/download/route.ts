import { NextRequest } from "next/server";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { extractMediaUrl } from "@/lib/extract/browser";
import { downloadToMp4 } from "@/lib/extract/ffmpeg";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const pageUrl = typeof body?.url === "string" ? body.url.trim() : "";

  if (!pageUrl) {
    return Response.json({ error: 'Falta el campo "url".' }, { status: 400 });
  }
  try {
    new URL(pageUrl);
  } catch {
    return Response.json({ error: "La URL no es válida." }, { status: 400 });
  }

  let dir: string | null = null;
  try {
    const { mediaUrl, headers } = await extractMediaUrl(pageUrl);

    dir = await mkdtemp(path.join(tmpdir(), "blobdl-"));
    const outPath = path.join(dir, "output.mp4");
    await downloadToMp4(mediaUrl, headers, outPath);

    const stats = await stat(outPath);
    const nodeStream = createReadStream(outPath);
    const dirToClean = dir;
    nodeStream.on("close", () => {
      rm(dirToClean, { recursive: true, force: true }).catch(() => {});
    });

    return new Response(Readable.toWeb(nodeStream) as unknown as ReadableStream, {
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(stats.size),
        "Content-Disposition": 'attachment; filename="video.mp4"',
      },
    });
  } catch (err) {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}
