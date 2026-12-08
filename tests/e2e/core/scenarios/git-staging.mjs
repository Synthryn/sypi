// The git plugin's staging screen, reached from the /commit panel's "Review changes" button.
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command, ready } from "./kit.js";
import { seedPluginWorkspace } from "../lib/plugin-workspace.mjs";
import { expect } from "../lib/expect.mjs";

const lines = Array.from({ length: 40 }, (_, i) => `line ${String(i + 1)}`);
const git = (cwd, ...args) =>
  spawnSync("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
  }).stdout;

export default [
  {
    id: "plugin-daily.git-staging",
    area: "plugin-daily",
    title:
      "Review changes opens the staging screen; one hunk is staged; phone size keeps controls reachable",
    timeoutMs: 100000,
    fixture: { plugins: ["git"], calm: true },
    async run(t) {
      const dir = t.fixture.workspace;
      seedPluginWorkspace(dir);
      // Leave only the two-hunk change uncommitted.
      git(dir, "checkout", "--", "README.md");
      rmSync(join(dir, "notes.txt"));
      writeFileSync(join(dir, "big.txt"), `${lines.join("\n")}\n`);
      git(dir, "add", "big.txt");
      git(dir, "commit", "-q", "-m", "add big");
      const edited = [...lines];
      edited[1] = "line 2 CHANGED-ONE";
      edited[34] = "line 35 CHANGED-TWO";
      writeFileSync(join(dir, "big.txt"), `${edited.join("\n")}\n`);

      const app = await ready(t, { cols: 150, rows: 44 });
      await t.step("open the staging screen", async () => {
        await command(app, "/commit");
        await app.waitFor(/Review changes/u, { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 800 });
        await app.tap(/Review changes/u);
        await app.waitFor(/Hunk 1 of 2/u, { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 800 });
        const text = (await app.screen()).text.join("\n");
        await app.shot(join(tmpdir(), "sypi-e2e-git-staging-wide.png"));
        expect(
          text.includes("CHANGED-TWO") && /Hunk 2 of 2/u.test(text),
          `diff content missing:\n${text}`,
        );
      });
      await t.step("stage the first hunk", async () => {
        await app.tap({ text: /Stage hunk/u, nth: 0 });
        await app.waitFor(() => git(dir, "diff", "--cached").includes("CHANGED-ONE"), {
          timeoutMs: 15000,
        });
        const cached = git(dir, "diff", "--cached");
        expect(!cached.includes("CHANGED-TWO"), `second hunk staged too:\n${cached}`);
        const worktree = git(dir, "diff");
        expect(worktree.includes("CHANGED-TWO") && !worktree.includes("CHANGED-ONE"), worktree);
      });
      await t.step("phone size", async () => {
        await app.resize(50, 30);
        await app.expectStable(undefined, { ms: 600 });
        const screen = await app.screen();
        const text = screen.text.join("\n");
        expect(/Hunk 1 of 1/u.test(text) && text.includes("CHANGED-TWO"), `narrow:\n${text}`);
        await app.shot(join(tmpdir(), "sypi-e2e-git-staging-narrow-top.png"));
        // The panel scrolls on a phone: the controls come into view by wheeling, whole and inside the width.
        for (let i = 0; i < 8 && (await app.find(/Stage hunk/u)).length === 0; i += 1)
          await app.scroll(/Hunk 1 of 1/u, "down", 3);
        await app.waitFor(/Stage hunk/u);
        await app.expectStable(undefined, { ms: 400 });
        const view = await app.screen();
        const button = (await app.find(/Stage hunk/u))[0];
        expect(button, `no Stage hunk control at 50x30:\n${view.text.join("\n")}`);
        expect(
          button.col + button.width <= view.cols && button.row < view.rows,
          `control clipped:\n${view.text.join("\n")}`,
        );
        await app.shot(join(tmpdir(), "sypi-e2e-git-staging-narrow.png"));
        await app.tap(/Stage hunk/u);
        await app.waitFor(() => git(dir, "diff").trim() === "", { timeoutMs: 15000 });
        expect(git(dir, "diff", "--cached").includes("CHANGED-TWO"), "second hunk not staged");
      });
    },
  },
];
