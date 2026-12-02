// First-run onboarding, step by step, in a launched app. First-run seed: empty home, onboarding from step 1.
// "signed-in" seed (model step): signed in to the fake model, onboarding still to do (its settings.toml is emptied).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, expectInside, rowBackground } from "../lib/expect.mjs";
import { textOf } from "./signin.mjs";

const STEP_OF = /Step \d+ of \d+/u;
const TITLES = [
  "Welcome",
  "Choose a starter",
  "Bring your settings",
  "Sign in to a provider",
  "Pick a model",
  "Permissions",
  "Quick-start bundles",
  "Choose a theme",
  "Key basics",
  "You are set",
];

async function begin(t, { signedIn = false, ...opts } = {}) {
  if (signedIn) writeFileSync(join(t.fixture.home, "config", "settings.toml"), "");
  const app = t.launch(opts);
  await app.waitFor("Welcome", { timeoutMs: 30000 });
  await app.expectStable();
  return app;
}

async function settled(app, ...keys) {
  for (const key of keys) {
    await app.press(key);
    await app.expectStable(undefined, { ms: 250 });
  }
}

/** Moves to step `n` (1-based) with the arrow key and waits for its title. */
async function gotoStep(app, n) {
  for (let i = 1; i < n; i += 1) await settled(app, "Right");
  await app.waitFor(TITLES[n - 1], { timeoutMs: 8000 });
  await app.expectStable();
}

/** After onboarding no second flow (the product tour, "Skip tour") may start over the composer. */
async function leaveTour(app) {
  await app.waitFor("Message SyPi", { timeoutMs: 10000 });
  await app.expectStable(undefined, { ms: 1000 });
  expect(!/Skip tour|\d of 10/u.test(await textOf(app)), "a product tour started after onboarding");
}

/** Rows of the modal: its close button on top, its Next/Finish button at the bottom. */
async function geometry(app) {
  const screen = await app.screen();
  const close = screen.text
    .map((line, row) => [row, line.lastIndexOf("✕")])
    .filter(([, col]) => col >= 0);
  const action = screen.text.findIndex((line) => /\b(Next|Finish)\b/u.test(line));
  return { top: close.at(-1)?.[0], bottom: action, screen };
}

export default [
  {
    id: "onboarding.welcome",
    area: "onboarding",
    title:
      "Welcome: calm intro, Skip and Next, no 'Step N of 10' text, no stray text cursor, Next highlights on hover",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await t.step("title, copy and the two buttons", async () => {
        await app.waitFor(/Set up SyPi/u);
        await app.waitFor("Skip");
        await app.waitFor("Next");
      });
      await t.step("no 'Step 1 of 10' text (the dots show progress)", async () => {
        expect(!STEP_OF.test(await textOf(app)), "the modal still prints 'Step N of M'");
      });
      await t.step("no blinking text cursor on a screen with no input", async () => {
        expect(
          (await app.screen()).cursor.hidden === true,
          "a text cursor is shown on the welcome step",
        );
      });
      await t.step("hovering Next changes its look", async () => {
        const before = await app.styleOf("Next");
        await app.hoverId("onboarding-next");
        await app.expectStable();
        const after = await app.styleOf("Next");
        expect(
          before.bg !== after.bg || before.fg !== after.fg || before.attrs !== after.attrs,
          "Next looks the same hovered",
        );
      });
    },
  },
  {
    id: "onboarding.starter",
    area: "onboarding",
    title:
      "Starter: cards for General, Review, Planning; click and arrows move the selection, hover highlights",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 2);
      const selected = async () => {
        const text = (await app.screen()).text;
        return text
          .filter((line) => /●\s+\S/u.test(line) && !/[◉]/u.test(line))
          .map((line) => line.replace(/.*●\s+/u, "").trim());
      };
      await t.step("the starter cards are listed", async () => {
        for (const name of ["General", "Review", "Planning"]) await app.waitFor(name);
      });
      await t.step("a first run offers an import, not 'keep the profile you have'", async () => {
        const text = await textOf(app);
        expect(/Import a profile/u.test(text), "no Import a profile card");
        expect(
          !/No starter|keep the profile you have/iu.test(text),
          "the blank card is still 'No starter'",
        );
      });
      await t.step("each card says how much it asks for", async () => {
        const text = await textOf(app);
        for (const risk of ["Edits files", "Read only", "Notes only"])
          expect(text.includes(risk), `no '${risk}' badge on the starter cards`);
      });
      await t.step("clicking a card selects it", async () => {
        await app.clickId("onboarding-starter-Review");
        await app.expectStable();
        expect(
          (await selected()).some((s) => s.startsWith("Review")),
          `selection is ${await selected()}`,
        );
      });
      await t.step("arrow keys move the selection", async () => {
        await settled(app, "Down");
        expect(
          (await selected()).some((s) => s.startsWith("Planning")),
          `selection after Down is ${await selected()}`,
        );
      });
      await t.step("hovering another card highlights it", async () => {
        const hit = await app.locate("General");
        await app.hoverId("onboarding-starter-General");
        await app.expectStable();
        const screen = await app.screen({ cells: true });
        const hovered = rowBackground(screen, hit.row, 30, 120);
        const other = rowBackground(screen, (await app.find("Review"))[0].row, 30, 120);
        expect(hovered !== other, "a hovered card looks like an untouched one");
      });
    },
  },
  {
    id: "onboarding.import",
    area: "onboarding",
    title:
      "Import: a padded visible path box, typed text shows, a named file is previewed before anything is written",
    fixture: { seed: "first-run" },
    async run(t) {
      writeFileSync(join(t.fixture.workspace, "AGENTS.md"), "# Rules\nBe brief.\n");
      const app = await begin(t);
      await gotoStep(app, 3);
      await t.step("the path field is a visible box with room around the text", async () => {
        const hit = await app.locate("path of the file or folder");
        const screen = await app.screen();
        const near = screen.text.slice(hit.row - 1, hit.row + 2).join("\n");
        expect(/[╭│╰]/u.test(near), `the path field has no box:\n${near}`);
        const line = screen.text[hit.row];
        expect(
          /│\s{1,}\S/u.test(line) || /\s{2,}path of the file/u.test(line),
          "the text touches the field's left edge",
        );
      });
      await t.step("a click focuses it and typing shows the path", async () => {
        await app.clickId("onboarding-import-path");
        await app.type("AGENTS.md");
        await app.waitFor("AGENTS.md", { timeoutMs: 5000 });
      });
      await t.step("Enter previews what would be created", async () => {
        await app.press("Enter");
        await app.waitFor(/preview|would|create|Rules/iu, { timeoutMs: 8000 });
        expect(
          /Preview import/u.test(await textOf(app)) || /would|create/iu.test(await textOf(app)),
          "no preview of the import",
        );
      });
    },
  },
  {
    id: "onboarding.intro",
    area: "onboarding",
    title: "Welcome animates in; the first key ends it without moving on, the next key moves on",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = t.launch();
      await app.waitFor("Welcome", { timeoutMs: 30000 });
      await t.step("any key skips the animation and stays on the welcome", async () => {
        await app.press("x");
        await app.expectStable(undefined, { ms: 400 });
        expect(!/Choose a starter/u.test(await textOf(app)), "the first key moved on");
        await app.waitFor(/Set up SyPi/u);
      });
      await t.step("the next key moves on", async () => {
        await app.press("Right");
        await app.waitFor("Choose a starter");
      });
    },
  },
  {
    id: "onboarding.import-pick",
    area: "onboarding",
    title:
      "Import lists the files found, a typed folder or file narrows the list, a click picks one, the picked files preview together",
    fixture: { seed: "first-run" },
    async run(t) {
      writeFileSync(join(t.fixture.workspace, "AGENTS.md"), "# Rules\nBe brief.\n");
      // The scenario's own HOME holds a CLAUDE.md: the list must find that one and never the real user's.
      mkdirSync(join(t.fixture.osHome, ".claude"), { recursive: true });
      writeFileSync(join(t.fixture.osHome, ".claude", "CLAUDE.md"), "# Mine\nBe kind.\n");
      const app = await begin(t);
      await gotoStep(app, 3);
      await t.step("the found files are listed", async () => {
        await app.waitFor("Found on this computer");
        await app.waitFor("CLAUDE.md", { timeoutMs: 5000 }); // the scenario's own ~/.claude
      });
      await t.step("typing narrows the list to that file", async () => {
        await app.clickId("onboarding-import-path");
        await app.type("AGENTS.md");
        await app.waitFor(/Found in AGENTS\.md/u, { timeoutMs: 5000 });
      });
      await t.step("clicking the row picks it and the button counts it", async () => {
        await app.clickId("onboarding-import-item-0");
        await app.waitFor("Preview 1 picked", { timeoutMs: 5000 });
      });
      await t.step("previewing the picked file shows what it would create", async () => {
        await app.clickId("onboarding-import-preview");
        await app.waitFor("Confirm import", { timeoutMs: 8000 });
      });
    },
  },
  {
    id: "onboarding.picker-esc",
    area: "onboarding",
    title: "Esc in the provider list closes it and the step keeps its keys",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 4);
      await app.clickId("onboarding-action");
      await app.waitFor("Search providers", { timeoutMs: 10000 });
      await app.press("Esc");
      await app.waitGone("Search providers", { timeoutMs: 8000 });
      await t.step("still on the provider step, not skipped out of onboarding", () =>
        app.waitFor("Sign in to a provider"),
      );
      await t.step("the arrow key still moves on", async () => {
        await app.expectStable();
        await app.press("Right");
        await app.waitFor("Pick a model", { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "onboarding.card-focus",
    area: "onboarding",
    title: "After a click on a starter card the keys still work",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 2);
      await app.clickId("onboarding-starter-Review");
      await app.expectStable();
      await settled(app, "Down");
      await app.press("Right");
      await app.waitFor("Bring your settings", { timeoutMs: 8000 });
    },
  },
  {
    id: "onboarding.provider",
    area: "onboarding",
    title:
      "Provider: Sign in opens the provider list over the step and leaving it returns to the same step",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 4);
      await t.step("clicking Sign in opens the provider list", async () => {
        await app.clickId("onboarding-action");
        await app.waitFor("Search providers", { timeoutMs: 10000 });
      });
      await t.step("closing it returns to step 4 with the modal intact", async () => {
        await app.clickId("modal-close");
        await app.waitGone("Search providers", { timeoutMs: 8000 });
        await app.waitFor("Sign in to a provider");
      });
    },
  },
  {
    id: "onboarding.model",
    area: "onboarding",
    title:
      "Model: the picker opens at once, Enter chooses with feedback, and the step then names the chosen model",
    fixture: { seed: "signed-in" },
    async run(t) {
      const app = await begin(t, { signedIn: true });
      await gotoStep(app, 5);
      await t.step("Choose model opens a list that includes the signed-in model", async () => {
        await app.clickId("onboarding-action");
        await app.waitFor("Search models", { timeoutMs: 5000 });
        await app.waitFor("Llama 3 8B");
      });
      await t.step("Enter chooses it and the picker closes", async () => {
        await app.press("Enter");
        await app.waitGone("Search models", { timeoutMs: 8000 });
      });
      await t.step("the step shows the chosen model instead of 'Pick a model'", async () => {
        await app.expectStable();
        const text = await textOf(app);
        expect(/Llama 3 8B/u.test(text), "the step does not name the chosen model");
        expect(!/Pick a model/u.test(text), "the step still says 'Pick a model'");
      });
    },
  },
  {
    id: "onboarding.grants",
    area: "onboarding",
    title:
      "Grants: a chosen starter's permissions are listed in plain words with a way to confirm them",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 2);
      await app.clickId("onboarding-starter-General");
      await app.expectStable();
      for (let i = 0; i < 4; i += 1) await settled(app, "Right");
      await app.waitFor("Permissions");
      await t.step("lists what the starter asks for", async () => {
        const text = await textOf(app);
        expect(!/No starter grants requested/u.test(text), "a chosen starter produced no grants");
        expect(/read|edit|command/iu.test(text), "no plain-language permission is listed");
      });
      await t.step("offers a way to confirm or decline", async () => {
        expect(
          /Allow|Confirm|Grant|Approve/u.test(await textOf(app)),
          "no control to confirm the permissions",
        );
      });
    },
  },
  {
    id: "onboarding.bundles",
    area: "onboarding",
    title: "Bundles: cards toggle on click and show their state; Next still advances",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 7);
      const marks = async () => (await textOf(app)).split("").filter((c) => c === "●").length;
      const before = await marks();
      await t.step("clicking Coding selects it", async () => {
        await app.clickId("onboarding-option-coding");
        await app.waitFor(
          (s) =>
            s.text
              .join("\n")
              .split("")
              .filter((c) => c === "●").length > before,
          { timeoutMs: 5000 },
        );
      });
      await t.step("clicking again deselects it", async () => {
        await app.clickId("onboarding-option-coding");
        await app.waitFor(
          (s) =>
            s.text
              .join("\n")
              .split("")
              .filter((c) => c === "●").length === before,
          { timeoutMs: 5000 },
        );
      });
      await t.step("Next moves on to the theme step", async () => {
        await app.clickId("onboarding-next");
        await app.waitFor("Choose a theme");
      });
    },
  },
  {
    id: "onboarding.theme",
    area: "onboarding",
    title:
      "Theme: moving the choice repaints the whole app live and the status line names the theme",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 8);
      const bgOf = async () => {
        const screen = await app.screen({ cells: true });
        return rowBackground(screen, 0);
      };
      const before = await bgOf();
      await t.step("choosing the next theme changes the background behind the modal", async () => {
        await settled(app, "Down");
        await app.waitFor(async (s) => rowBackground(s, 0) !== before, { timeoutMs: 8000 });
      });
      await t.step("the status line names the new theme", async () => {
        expect(
          !/Synthryn Dark/u.test((await app.screen()).text.at(-1)),
          "status line still names the old theme",
        );
      });
    },
  },
  {
    id: "onboarding.keys",
    area: "onboarding",
    title: "Keys: the basics are listed with each key chip next to its action, not at the far edge",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 9);
      for (const [action, chord] of [
        ["Command palette", /ctrl\+shift\+p/u],
        ["New session", /ctrl\+n/u],
        ["Settings", /ctrl\+,/u],
      ])
        await t.step(`${action} has its chip close by`, async () => {
          const hit = await app.locate(action);
          const line = (await app.screen()).text[hit.row];
          const at = line.search(chord);
          expect(at >= 0, `no ${chord} on the ${action} row`);
          expect(
            at - (hit.col + hit.width) <= 40,
            `the key chip is ${at - hit.col - hit.width} cells from "${action}"`,
          );
        });
    },
  },
  {
    id: "onboarding.done",
    area: "onboarding",
    title:
      "Done: 'You are set' with Finish; Finish closes the modal onto the composer and records it",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await gotoStep(app, 10);
      await t.step("Finish is offered", () => app.waitFor("Finish"));
      await t.step("clicking Finish lands on the composer", async () => {
        await app.clickId("onboarding-next");
        await app.waitGone("You are set", { timeoutMs: 10000 });
        await leaveTour(app);
      });
      await t.step("settings.toml records onboarding as done", async () => {
        await app.expectStable();
        const toml = readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");
        expect(/\[onboarding\][^[]*done = true/u.test(toml), `not recorded:\n${toml}`);
      });
    },
  },
  {
    id: "onboarding.navigation",
    area: "onboarding",
    title:
      "Back, Next, Skip, Skip all (Esc), step dots: the modal keeps one size across all ten steps and prints no step counter",
    fixture: { seed: "first-run" },
    timeoutMs: 150000,
    async run(t) {
      const app = await begin(t);
      const sizes = [];
      const problems = [];
      await t.step("walk the ten steps with Next and compare the modal's size", async () => {
        for (let n = 1; n <= 10; n += 1) {
          await app.waitFor(TITLES[n - 1]);
          await app.expectStable();
          const g = await geometry(app);
          const text = g.screen.text.join("\n");
          const dots = (text.match(/[●◉○]/gu) ?? []).length;
          if (dots < 10) problems.push(`step ${n}: ${dots} progress dots`);
          if (STEP_OF.test(text)) problems.push(`step ${n} prints a step counter`);
          sizes.push(`${n}:${g.top}-${g.bottom}`);
          if (n < 10) await app.clickId("onboarding-next");
        }
        const spans = new Set(sizes.map((s) => s.split(":")[1]));
        if (spans.size !== 1)
          problems.push(
            `the modal changes size between steps (rows top-bottom): ${sizes.join("  ")}`,
          );
      });
      await t.step("Back returns to the previous step", async () => {
        await app.clickId("onboarding-back");
        await app.waitFor(TITLES[8]);
      });
      await t.step("Esc skips everything", async () => {
        await app.press("Esc");
        await app.waitGone(/Key basics|You are set/u, { timeoutMs: 8000 });
      });
      expect(problems.length === 0, `navigation problems:\n${problems.join("\n")}`);
    },
  },
  {
    id: "onboarding.skip-remembered",
    area: "onboarding",
    title: "Skipping all writes onboarding.done and onboarding never comes back after a relaunch",
    fixture: { seed: "first-run" },
    async run(t) {
      const app = await begin(t);
      await t.step("Esc skips all", async () => {
        await app.press("Esc");
        await app.waitGone(/Set up SyPi/u, { timeoutMs: 8000 });
        await leaveTour(app);
      });
      await t.step("it is written down", () => {
        const toml = readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");
        expect(/\[onboarding\][^[]*done = true/u.test(toml), `not recorded:\n${toml}`);
      });
      await t.step("a relaunch goes straight to the composer", async () => {
        // close() ends client and runtime together (quit() mistakes a lingering runtime for an orphan: processesOf cuts commands at 160 chars)
        await app.close();
        const again = t.launch();
        await again.waitFor("Message SyPi", { timeoutMs: 30000 });
        await again.expectStable();
        expect(!/Set up SyPi|Step \d+ of 10/u.test(await textOf(again)), "onboarding came back");
      });
    },
  },
  {
    id: "onboarding.narrow",
    area: "onboarding",
    title:
      "Onboarding at 45x60: every step keeps its close button and navigation buttons on screen",
    fixture: { seed: "first-run" },
    timeoutMs: 150000,
    async run(t) {
      const app = await begin(t, { cols: 45, rows: 60 });
      const problems = [];
      for (let n = 1; n <= 10; n += 1) {
        await t.step(`step ${n}`, async () => {
          await app.waitFor(TITLES[n - 1], { timeoutMs: 8000 });
          await app.expectStable();
          const screen = await app.screen();
          for (const name of [n === 10 ? "Finish" : "Next", "Skip"]) {
            const hit = (await app.find(name))[0];
            if (hit === undefined) problems.push(`step ${n}: no ${name} button`);
            else
              try {
                expectInside(hit, { cols: 45, rows: 60 }, name);
              } catch (error) {
                problems.push(`step ${n}: ${error.message}`);
              }
          }
          if (!screen.text.join("").includes("✕")) problems.push(`step ${n}: no close button`);
          if (n < 10) await settled(app, "Right");
        });
      }
      expect(problems.length === 0, `narrow problems:\n${problems.join("\n")}`);
    },
  },
];
