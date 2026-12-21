#!/usr/bin/env node
// `pnpm media`: records the README media from the built client running its scripted fixtures, so
// no provider or API key is involved. Needs vhs, ffmpeg, git and the
// JetBrainsMono Nerd Font. `pnpm media hero panes` records only those tapes.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = dirname(fileURLToPath(import.meta.url));
const root = resolve(source, "..", "..");
const media = join(root, "docs", "public", "media");
const entry = join(root, "dist", "apps", "sypi", "src", "main.js");
if (!existsSync(entry)) throw new Error("media: dist is missing; run pnpm run build first");

const MB = 1024 * 1024;
const GIF_LIMIT = 3 * MB;
const TOTAL_LIMIT = 15 * MB;

// A throwaway home and project: nothing from the person recording shows up in a picture.
mkdirSync("/tmp/sypi-media", { recursive: true });
const sandbox = realpathSync("/tmp/sypi-media");
const home = join(sandbox, "home");
const project = join(home, "acme-api");
const bin = join(sandbox, "bin");

function demo() {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  const files = {
    "src/app.ts": "import { serve } from './server.ts';\n\nexport const greeting = 'hi';\n",
    "src/server.ts":
      "export function serve(port: number): void {\n  console.log(`listening on ${port}`);\n}\n",
    "README.md": "# acme-api\n",
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text);
  const git = (...args) => execFileSync("git", args, { cwd: project, env: env(), stdio: "ignore" });
  git("init", "-b", "main");
  git("add", ".");
  git("commit", "-m", "feat: serve the api");
  writeFileSync(join(project, "src/app.ts"), files["src/app.ts"].replace("'hi'", "'hello'"));

  const config = join(sandbox, "config.toml");
  writeFileSync(
    config,
    '[statusline]\nleft = "model,workspace,git"\nright = "context,agents,run"\n',
  );
  const shim = join(bin, "sypi");
  writeFileSync(
    shim,
    `#!/bin/sh\nexec "${process.execPath}" "${entry}" --config-file "${config}" "$@"\n`,
  );
  chmodSync(shim, 0o755);
}

function env() {
  const kept = Object.entries(process.env).filter(
    ([name]) =>
      !/^(?:SSH_|TMUX|ZELLIJ|HERDR|XDG_|SYPI_|TERM_PROGRAM|KITTY_|NO_COLOR|FORCE_COLOR|CI$)/u.test(
        name,
      ),
  );
  return {
    ...Object.fromEntries(kept),
    HOME: home,
    SYPI_HOME: join(home, ".sypi"),
    PATH: `${bin}:${process.env.PATH}`,
    TZ: "UTC",
    // VHS draws 24-bit colour but does not announce it; without this SyPi falls back to brackets.
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    GIT_AUTHOR_NAME: "Ada",
    GIT_AUTHOR_EMAIL: "ada@example.com",
    GIT_COMMITTER_NAME: "Ada",
    GIT_COMMITTER_EMAIL: "ada@example.com",
  };
}

const all = readdirSync(source)
  .filter((name) => name.endsWith(".tape") && name !== "common.tape")
  .map((name) => name.slice(0, -".tape".length));
const chosen = process.argv.slice(2).filter((name) => name !== "--");
const unknown = chosen.filter((name) => !all.includes(name));
if (unknown.length > 0) throw new Error(`media: no tape named ${unknown.join(", ")}`);

mkdirSync(media, { recursive: true });
for (const name of chosen.length > 0 ? chosen : all) {
  demo();
  execFileSync("vhs", [join(source, `${name}.tape`)], {
    cwd: source,
    env: env(),
    stdio: "inherit",
  });
}
rmSync(sandbox, { recursive: true, force: true });

let total = 0;
const over = [];
for (const name of readdirSync(media)) {
  const { size } = statSync(join(media, name));
  total += size;
  if (name.endsWith(".gif") && size > GIF_LIMIT) over.push(`${name} is over 3 MB`);
  process.stdout.write(`${(size / MB).toFixed(2).padStart(6)} MB  ${name}\n`);
}
if (total > TOTAL_LIMIT) over.push("docs/public/media is over 15 MB");
if (over.length > 0) throw new Error(`media: ${over.join("; ")}`);
