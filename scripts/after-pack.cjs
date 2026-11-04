// electron-builder hook (see `build.afterPack` in package.json).
//
// `extraResources` silently skips any folder named `node_modules`, so the standalone
// server's dependencies (.next/standalone/node_modules) never reach resources/server on
// their own. Copy them in explicitly, right after the app dir is assembled and before the
// installer is built.
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const resourcesDir =
    context.electronPlatformName === "darwin"
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
      : path.join(context.appOutDir, "resources");

  const from = path.join(context.packager.projectDir, ".next", "standalone", "node_modules");
  const to = path.join(resourcesDir, "server", "node_modules");

  if (!fs.existsSync(from)) {
    throw new Error(`[after-pack] Falta ${from} — ejecuta \`next build\` con BLOBDL_STANDALONE=1 y scripts/prepare-standalone.mjs antes.`);
  }
  fs.cpSync(from, to, { recursive: true });
  console.log(`[after-pack] node_modules del servidor copiado a ${to}`);
};
