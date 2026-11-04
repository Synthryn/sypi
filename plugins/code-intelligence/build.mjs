import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

await build({
  entryPoints: ["src/main.ts", "src/server.ts"],
  bundle: true,
  external: ["typescript"],
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "dist",
});
// Keep the dependency's runtime below the host's 8 MiB archive-entry limit.
const source = "node_modules/typescript";
const target = "dist/node_modules/typescript";
mkdirSync(join(target, "lib"), { recursive: true });
for (const name of ["package.json", "LICENSE.txt", "ThirdPartyNoticeText.txt"])
  copyFileSync(join(source, name), join(target, name));
for (const name of readdirSync(join(source, "lib")))
  if (name.startsWith("lib.") && name.endsWith(".d.ts"))
    copyFileSync(join(source, "lib", name), join(target, "lib", name));
await build({
  entryPoints: [join(source, "lib/typescript.js")],
  minify: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  outfile: join(target, "lib/typescript.js"),
});
// The host parses the archived manifest as one compact control frame; indentation is refused.
writeFileSync(
  "plugin-manifest.json",
  `${JSON.stringify(JSON.parse(readFileSync("sypi-plugin.json", "utf8")))}\n`,
);
