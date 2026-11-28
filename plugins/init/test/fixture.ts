import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const FILES: Record<string, string> = {
  "package.json": JSON.stringify({
    name: "demo-app",
    description: "A demo application",
    scripts: {
      build: "tsc",
      test: "vitest run",
      lint: "oxlint",
      "test:e2e": "playwright test",
      postinstall: "x",
    },
    engines: { node: ">=22" },
  }),
  "pnpm-lock.yaml": "lockfileVersion: 9\n",
  "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
  ".editorconfig": "root = true\n[*]\nindent_style = space\nindent_size = 2\n",
  Makefile: "build:\n\ttsc\n\nrelease:\n\t./release.sh\n\n.PHONY: build\n",
  "src/index.ts": "export {};\n",
  "docs/README.md": "Guides for contributors.\n",
  "node_modules/dep/package.json": "{}",
  "README.md": "# Demo\n\nA demo.\n",
};

export function makeWorkspace(files: Record<string, string> = FILES) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-init-")));
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  for (const [name, text] of Object.entries(files)) put(name, text);
  return { root, put, remove: () => rmSync(root, { recursive: true, force: true }) };
}
