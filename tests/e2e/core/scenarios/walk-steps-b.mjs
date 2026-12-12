// WALKTHROUGH.md steps 9.1, 12.1-12.2 and 14.1 where no other walk file does them the user's way:
// the slash menu's ranking, dialogs sitting centred and closing with their ×, and a profile's model.
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";
import { signInAnthropic, startFakeAnthropic } from "./signin.mjs";

/** The slash menu's rows: the screen's lines between the box's top and bottom edges. */
const menuRows = (screen) => {
  const top = screen.text.findIndex((line) => /╭/u.test(line));
  const bottom = screen.text.findIndex((line, i) => i > top && /╰/u.test(line));
  return top < 0 || bottom < 0 ? [] : screen.text.slice(top + 1, bottom).map((l) => l.trim());
};

/** Blank cells left of a dialog's title and right of its ✕ on the title row, or undefined when none. */
const margins = (screen) => {
  const line = screen.text.find((l) => l.includes("✕"));
  return line === undefined
    ? undefined
    : {
        left: line.length - line.trimStart().length,
        right: screen.cols - line.lastIndexOf("✕") - 1,
      };
};

const DIALOGS = [
  ["/status", "Connections"],
  ["/model", "Search models"],
  ["/login", "Search providers"],
  ["/keys", "Search shortcuts"], // not "Hotkeys": the slash menu row says that too
  ["/permissions", "Permissions"],
  ["/settings", "Search settings"],
];

export default [
  {
    id: "walk.slash-rank",
    area: "walk",
    title: "9.1 The slash menu ranks by relevance: the command you are spelling comes first",
    async run(t) {
      const app = await ready(t);
      for (const [typed, first] of [
        ["mod", "/model"],
        ["the", "/theme"],
        ["perm", "/permissions"],
      ]) {
        await t.step(`/${typed} puts ${first} on the first row`, async () => {
          await app.type(`/${typed}`);
          await app.waitFor(first);
          await app.expectStable(undefined, { ms: 300 });
          const rows = menuRows(await app.screen());
          expect(
            rows[0]?.includes(first),
            `first row is not ${first}:\n${rows.slice(0, 4).join("\n")}`,
          );
          // Esc is a lone ESC: a Backspace read with it is Alt+Backspace, so wait for the menu to close first.
          await app.press("Esc");
          await app.waitGone(first);
          for (let i = 0; i <= typed.length; i += 1) await app.press("Backspace");
          await app.waitGone(`/${typed}`);
        });
      }
    },
  },
  {
    id: "walk.dialogs-centred",
    area: "walk",
    title:
      "12.1 Settings, status, model, sign-in, keys and permissions open centred, at a wide and at a phone-width size",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      for (const [slash, marker] of DIALOGS) {
        await t.step(`${slash} sits centred`, async () => {
          await command(app, slash);
          await app.waitFor(marker, { timeoutMs: 15000 });
          await app.expectStable(undefined, { ms: 500 });
          const m = margins(await app.screen());
          expect(m !== undefined, `${slash}: no frame on screen`);
          const { cols } = app.size;
          // Equal margins; on a wide screen they are not zero, so the dialog is not just full width.
          expect(
            Math.abs(m.left - m.right) <= 2 && (cols < 80 || m.left > 0),
            `${slash}: not centred at ${cols} columns, ${m.left} cells left and ${m.right} right`,
          );
          await app.press("Esc");
          await app.waitGone(marker, { timeoutMs: 8000 });
        });
      }
    },
  },
  {
    id: "walk.dialogs-x",
    area: "walk",
    title:
      "12.2 The × closes status, keys, permissions and the whole sign-in dialog, on a wide and a phone-portrait screen",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      for (const [cols, rows] of [
        [150, 44],
        [45, 60],
      ]) {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        for (const [slash, marker] of DIALOGS.filter(
          ([s]) => s !== "/settings" && s !== "/model",
        )) {
          await t.step(`${cols}x${rows}: ${slash} closes with the ×`, async () => {
            await command(app, slash);
            await app.waitFor(marker, { timeoutMs: 15000 });
            await app.expectStable(undefined, { ms: 400 });
            await app.clickId("modal-close");
            await app.waitGone(marker, { timeoutMs: 8000 });
            await app.waitFor("Message SyPi");
          });
        }
        await t.step(
          `${cols}x${rows}: the × on a provider form closes the whole dialog`,
          async () => {
            await command(app, "/login");
            await app.waitFor("Search providers");
            await app.type("custom");
            await app.waitFor("Custom endpoint");
            await app.press("Down", "Enter");
            await app.waitFor("Endpoint URL");
            await app.clickId("login-field-url");
            await app.type("https://models.example.com/v1/chat/completions");
            await app.clickId("login-save");
            await app.waitFor("models.example.com?");
            await app.clickId("modal-close");
            await app.waitGone("Sign in to Custom endpoint", { timeoutMs: 8000 });
            await app.waitGone("Search providers", { timeoutMs: 8000 });
            await app.waitFor("Message SyPi");
          },
        );
      }
    },
  },
  {
    id: "walk.profile-model",
    area: "walk",
    title:
      "14.1 With two signed-in models, a profile's model row cycles to the next one and the choice is still there after Save and reopening",
    timeoutMs: 120000,
    async run(t) {
      const fake = await startFakeAnthropic(t);
      try {
        const app = await ready(t, { env: fake.env });
        await signInAnthropic(app);
        await app.clickId("modal-close");
        await app.waitFor("Message SyPi");
        await app.expectStable();
        const modelRow = async () => {
          await command(app, "/profile");
          await app.waitId("profile-editor-row-provider", { timeoutMs: 15000 });
          await app.expectStable(undefined, { ms: 400 });
          return modelRowText(app);
        };
        const before = await modelRow();
        expect(before !== undefined, "no model row in the profile editor");
        await t.step("Enter on the model row changes the value shown", async () => {
          await app.clickId("profile-editor-row-provider");
          await app.press("Enter");
          await app.waitFor(async () => (await modelRowText(app)) !== before, { timeoutMs: 10000 });
        });
        const cycled = await modelRowText(app);
        await t.step("Save keeps it: reopening shows the cycled model", async () => {
          await app.clickId("profile-save");
          await app.expectStable(undefined, { ms: 500 });
          await app.press("Esc");
          await app.waitGone("Compaction");
          expect((await modelRow()) === cycled, "the saved model is not the cycled one");
        });
      } finally {
        fake.close();
      }
    },
  },
];

/** The profile editor's Model row as shown. */
async function modelRowText(app) {
  return (await app.screen()).text.find((l) => /^\s+Model\s{2,}\S/u.test(l))?.trim();
}
