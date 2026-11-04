// Completes Next's standalone output for packaging. `next build` with output "standalone"
// emits .next/standalone (server.js + only the node_modules it needs) but deliberately
// leaves out the static assets (.next/static) and public/, expecting them to be copied
// next to it. electron-builder then ships .next/standalone as resources/server
// (see `extraResources` in package.json).
import { cpSync, existsSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const standalone = path.join(root, ".next", "standalone");

if (!existsSync(path.join(standalone, "server.js"))) {
  console.error("[prepare-standalone] Falta .next/standalone/server.js — ejecuta `next build` con BLOBDL_STANDALONE=1.");
  process.exit(1);
}

cpSync(path.join(root, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
if (existsSync(path.join(root, "public"))) {
  cpSync(path.join(root, "public"), path.join(standalone, "public"), { recursive: true });
}
console.log("[prepare-standalone] listo:", standalone);
