// The git plugin's staging screen, reached from the /commit panel's "Review changes" button.
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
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
      // A wheel gesture glides to its row and the client renders each frame of it late when the machine
      // is busy: a screen unchanged for a few hundred ms can still be mid-glide, so the position is
      // only judged after a pause longer than a late frame.
      const glided = () => app.expectStable(undefined, { ms: 1500 });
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
        // A review screen opens at its top: the first hunk's header is in view, not scrolled past.
        expect(/Hunk 1 of 2/u.test(text), `opened scrolled past the first hunk:\n${text}`);
        expect(text.includes("CHANGED-ONE"), `first hunk's lines missing:\n${text}`);
        // The panel is shorter than the two hunks: wheeling brings the second one into view.
        // The header can scroll in a row before its lines do, so wheel until the changed line shows.
        // Each step waits for the glide to land, so the loop judges where the wheel stopped, not a frame
        // on the way there.
        for (let i = 0; i < 12 && (await app.find(/CHANGED-TWO/u)).length === 0; i += 1) {
          await app.scroll(/Hunk \d of 2/u, "down", 3);
          await glided();
        }
        await app.waitFor(/Hunk 2 of 2/u);
        await app.waitFor(/CHANGED-TWO/u);
        await app.expectStable(undefined, { ms: 400 });
        const lower = (await app.screen()).text.join("\n");
        expect(lower.includes("CHANGED-TWO"), `second hunk's lines missing:\n${lower}`);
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
        // The panel is a few rows tall on a phone: wheel from its top until the control's label first
        // shows, which leaves its bottom padding row cut by the panel's edge (under the "More below" cue).
        // Tapping it there must press it: the focus must not scroll it out from under the pointer.
        // The client can still be redrawing the new size after the resize settles, so the control is only
        // judged once the screen has stopped changing.
        const edge = async () => {
          const [stage] = await app.find(/Stage hunk/u);
          const [cue] = await app.find(/More below/u);
          return stage !== undefined && cue !== undefined && stage.row + 1 >= cue.row;
        };
        // A wheel notch moves several rows, so where the label first shows depends on the panel's height:
        // try a few window heights until the notch lands it against the edge.
        const wheel = /Review changes|Hunk|View|Stage|Select|Discard|staged/u;
        for (let rows = 30; rows < 40; rows += 1) {
          await app.resize(50, rows);
          await glided();
          await app.scroll(wheel, "up", 12);
          await app.expectStable(undefined, { ms: 400 });
          for (let i = 0; i < 30 && (await app.find(/Stage hunk/u)).length === 0; i += 1) {
            await app.scroll(wheel, "down", 1);
            await app.expectStable(undefined, { ms: 400 });
          }
          await glided();
          if (await edge()) break;
        }
        expect(
          await edge(),
          `Stage hunk is not against the panel's edge:\n${(await app.screen()).text.join("\n")}`,
        );
        const view = await app.screen();
        expect(
          /Hunk 1 of 1/u.test(view.text.join("\n")) || view.text.join("\n").includes("CHANGED-TWO"),
          `narrow:\n${view.text.join("\n")}`,
        );
        const button = (await app.find(/Stage hunk/u))[0];
        expect(button, `no Stage hunk control at 50x30:\n${view.text.join("\n")}`);
        expect(
          button.col + button.width <= view.cols && button.row < view.rows,
          `control clipped:\n${view.text.join("\n")}`,
        );
        await app.tap(/Stage hunk/u);
        await app.waitFor(() => git(dir, "diff").trim() === "", { timeoutMs: 15000 });
        expect(git(dir, "diff", "--cached").includes("CHANGED-TWO"), "second hunk not staged");
      });
    },
  },
];
