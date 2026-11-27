// reader-formats end to end: the model lists an archive; the result card (a file tree) is captured
// collapsed and expanded, to check every row of the tree is drawn whole.
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  capture,
  check,
  click,
  connect,
  installPlugin,
  sendMessage,
  sleep,
  transcript,
  useFakeModel,
} from "./lib.mjs";

/** What the scripted model does for each prompt. */
export const scripts = {
  "list the archive": { tool: "archive.list", args: { path: "sample.tar" } },
};

/** A small project tree packed as `sample.tar` in the workspace. */
function packSample(workspace) {
  const tree = join(workspace, "pack");
  for (const dir of ["src/app", "src/lib", "docs", "tests/unit"])
    mkdirSync(join(tree, dir), { recursive: true });
  for (const file of [
    "README.md",
    "package.json",
    "src/app/main.ts",
    "src/app/view.tsx",
    "src/lib/util.ts",
    "docs/guide.md",
    "tests/unit/main.test.ts",
  ])
    writeFileSync(join(tree, file), `${file}\n`.repeat(40));
  const packed = spawnSync("tar", ["-cf", join(workspace, "sample.tar"), "-C", tree, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  if (packed.status !== 0) throw new Error("tar failed");
}

export async function readerFormats({ run, out, model, log }) {
  packSample(run.workspace);
  const client = await connect(run.state);
  await useFakeModel(client, model.provider);
  await installPlugin(client, "reader-formats");
  await sleep(1500);
  await sendMessage(client, "list the archive sample.tar");
  await sleep(1500);
  log(capture(run, join(out, "reader-1-collapsed.png"), { settle: 3, rows: 60, cellsOnly: true }));
  log(
    capture(run, join(out, "reader-2-tree.png"), {
      settle: 2.5,
      rows: 60,
      cellsOnly: true,
      keys: [click(12, 10)],
    }),
  );
  // "Show more" grows the card by every hidden row: they must all be drawn whole.
  log(
    capture(run, join(out, "reader-3-all.png"), {
      settle: 2.5,
      rows: 60,
      cellsOnly: true,
      keys: [click(12, 10), click(12, 32)],
    }),
  );
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "archive.list returned the tree",
    tools.some((entry) => /src\/app\/main\.ts/u.test(entry.content)),
  );
}
