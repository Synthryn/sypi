import { build } from "esbuild";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";

// The TypeScript 7 JavaScript API is bundled into main.js; the native compiler is never part of the
// archive (the installer caps it at 8 MiB per entry), it is downloaded on request.
rmSync("dist", { recursive: true, force: true });
await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["web-tree-sitter"],
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "dist",
});
// The tree-sitter runtime (optional, not part of the default artifact) is added only on request;
// without it the other languages report the runtime as unavailable.
if (process.env["CODE_INTELLIGENCE_TREE_SITTER"] === "1")
  cpSync("node_modules/web-tree-sitter", "dist/node_modules/web-tree-sitter", {
    recursive: true,
    filter: (path) => !/\.(map|d\.ts|d\.cts)$/u.test(path) && !path.includes("debug"),
  });
// The host parses the archived manifest as one compact control frame; indentation is refused.
writeFileSync(
  "plugin-manifest.json",
  `${JSON.stringify(JSON.parse(readFileSync("sypi-plugin.json", "utf8")))}\n`,
);
