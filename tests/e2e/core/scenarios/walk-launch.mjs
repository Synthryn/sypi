// WALKTHROUGH.md parts 1 and 2 done the way a person does them: the onboarding arrow keys, a growing
// multi-line composer, and the two optional sign-in cards (custom endpoint, Antigravity install).
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, expectInside } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";
import { textOf } from "./signin.mjs";

const TITLES = [
  "Welcome",
  "Choose a starter",
  "Bring your settings",
  "Sign in to a provider",
  "Permissions",
  "Quick-start bundles",
  "Choose a theme",
  "Key basics",
  "You are set",
];

/** A fake ACP Registry and archive size, so the Antigravity install card has a release to describe. */
function fakeRegistry() {
  const preload = join(mkdtempSync("/private/tmp/ag-"), "preload.mjs");
  writeFileSync(
    preload,
    `const real = globalThis.fetch;
const key = \`\${process.platform}-\${process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch}\`;
const registry = { agents: [{ id: "antigravity-acp", version: "1.2.3", license_url: "https://antigravity.google/terms",
  distribution: { binary: { [key]: { archive: "https://dl.google.com/antigravity/agent-1.2.3.zip", cmd: "./agent", args: ["--acp"], sha256: "ab".repeat(32) } } } }] };
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url === "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json")
    return Promise.resolve(new Response(JSON.stringify(registry), { headers: { "content-type": "application/json" } }));
  if (url.startsWith("https://dl.google.com/") && init?.method === "HEAD")
    return Promise.resolve(new Response(null, { headers: { "content-length": "73400320" } }));
  return real(input, init);
};
`,
  );
  return { NODE_OPTIONS: `--import ${preload}` };
}

/** Opens /login and picks the provider whose row id starts with `prefix`. */
async function openProvider(app, prefix, wait) {
  await command(app, "/login");
  await app.waitFor("Search providers");
  await app.expectStable();
  await app.type(wait);
  await app.expectStable();
  await app.clickId(await app.waitIdPrefix(prefix));
}

/** Every button of the dialog sits fully inside the window. */
async function buttonsInside(app, ids) {
  const size = app.size;
  for (const id of ids) expectInside(await app.boundsOf(id), size, id);
}

/**
 * The release details scroll inside the install card (the warning and the choice stay in view), so
 * wheel through them and gather what each stop shows; fails naming the first part never shown.
 */
async function scrolledText(app, parts) {
  const label = /Version|Downloaded from|Size|SHA-256|Verification|Location|Runs|License/u;
  let seen = await textOf(app);
  for (let stops = 0; stops < 30 && !parts.every((part) => seen.includes(part)); stops += 1) {
    await app.scroll(label, "down", 3);
    await app.expectStable();
    seen += `\n${await textOf(app)}`;
  }
  for (const part of parts) expect(seen.includes(part), `the install card lacks ${part}:\n${seen}`);
  return seen;
}

export default [
  {
    id: "walk.onboarding-arrows",
    area: "walk",
    title:
      "2.1 The arrow keys step through all 9 onboarding steps, ← goes back one, and a click on Next still works",
    fixture: { seed: "first-run" },
    timeoutMs: 150000,
    async run(t) {
      const app = t.launch();
      await app.waitFor("Welcome", { timeoutMs: 30000 });
      await app.expectStable();
      await t.step("→ walks the nine steps in order", async () => {
        for (let n = 1; n < 9; n += 1) {
          // On the theme step the first Right only crosses from the dark column to the light one.
          if (TITLES[n - 1] === "Choose a theme") await app.press("Right");
          await app.press("Right");
          await app.waitFor(TITLES[n], { timeoutMs: 8000 });
          await app.expectStable(undefined, { ms: 250 });
        }
      });
      await t.step("← goes back one step", async () => {
        await app.press("Left");
        await app.waitFor(TITLES[7], { timeoutMs: 8000 });
        await app.expectStable(undefined, { ms: 250 });
        await app.press("Left");
        await app.waitFor(TITLES[6], { timeoutMs: 8000 });
      });
      await t.step("the mouse moves on too", async () => {
        await app.expectStable(undefined, { ms: 250 });
        await app.clickId("onboarding-next");
        await app.waitFor(TITLES[7], { timeoutMs: 8000 });
      });
    },
  },
  {
    id: "walk.composer-grow",
    area: "walk",
    title:
      "4.1 Shift+Enter lines grow the composer upward, Send stays one button in the same corner, and Enter then sends",
    async run(t) {
      const app = await ready(t);
      await app.expectStable();
      const before = {
        input: await app.boundsOf("composer-input"),
        send: await app.boundsOf("composer-send"),
      };
      for (const line of ["one", "two", "three", "four", "five"]) {
        await app.type(line);
        await app.waitFor(line);
        if (line !== "five") await app.press("Shift+Enter");
      }
      await app.expectStable(undefined, { ms: 400 });
      await t.step("the box grew and nothing tore", async () => {
        const input = await app.boundsOf("composer-input");
        const send = await app.boundsOf("composer-send");
        expect(
          input.height > before.input.height,
          `the field did not grow: ${before.input.height} -> ${input.height} rows`,
        );
        expectInside(input, app.size, "composer field");
        expectInside(send, app.size, "Send");
        expect(
          send.width === before.send.width && send.height === before.send.height,
          `Send changed size: ${before.send.width}x${before.send.height} -> ${send.width}x${send.height}`,
        );
        const lines = await Promise.all(["one", "five"].map((word) => app.locate(word)));
        expect(lines[1].row > lines[0].row + 3, "the five lines are not on five rows");
        const bottom = (await app.find("runtime"))[0];
        expect(
          bottom === undefined || bottom.row > send.row,
          "the status line moved up into the composer",
        );
      });
      await t.step("Enter sends all five lines as one message", async () => {
        await app.press("Enter");
        await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
        await app.waitFor("five");
      });
    },
  },
  {
    id: "walk.endpoint-cancel",
    area: "walk",
    title:
      "5.3 Custom endpoint: a remote https URL and Sign in give an Allow / Cancel card naming the host, and Cancel sends nothing",
    async run(t) {
      const app = await ready(t);
      await openProvider(app, "provider-row-custom-endpoint", "Custom");
      await app.waitFor("Endpoint URL");
      await t.step("an https URL and Sign in raise the card", async () => {
        await app.clickId("login-field-url");
        await app.type("https://models.example.com/v1");
        await app.clickId("login-save");
        await app.waitFor("models.example.com?");
        await app.expectStable();
        await buttonsInside(app, ["login-allow", "login-decline"]);
      });
      await t.step("Cancel returns to the form and the dialog stays open", async () => {
        await app.clickId("login-decline");
        await app.waitFor("Endpoint URL");
        expect((await app.find("models.example.com?")).length === 0, "the card is still shown");
        expect(!/Signed in/u.test(await textOf(app)), "Cancel signed in to the endpoint anyway");
      });
      await t.step("Esc on the form closes the whole dialog", async () => {
        await app.press("Esc");
        await app.waitGone("Endpoint URL");
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "walk.antigravity-install",
    area: "walk",
    title:
      "5.4 Antigravity: the form shows its warnings, Start sign-in shows the install card (source, version, size, checksum, what it runs) and Cancel installs nothing",
    async run(t) {
      const app = await ready(t, { env: fakeRegistry() });
      await openProvider(app, "provider-row-antigravity", "Antigravity");
      await t.step("the form shows its warnings first", async () => {
        await app.waitFor("Start sign-in");
        await app.expectStable();
        const text = await textOf(app);
        expect(/WARNING|warning/u.test(text), `no warning on the form:\n${text}`);
        await buttonsInside(app, ["login-start", "login-cancel"]);
      });
      await t.step("Start sign-in shows what would be installed", async () => {
        await app.clickId("login-start");
        await app.waitFor("1.2.3", { timeoutMs: 20000 });
        await app.expectStable();
        await scrolledText(app, ["dl.google.com", "70.0 MiB", "abababab", "--acp"]);
        await buttonsInside(app, ["login-install-approve", "login-install-cancel"]);
      });
      await t.step("Cancel downloads nothing and returns to the form", async () => {
        await app.clickId("login-install-cancel");
        await app.waitFor("Start sign-in");
        expect((await app.find("dl.google.com")).length === 0, "the install card is still shown");
      });
    },
  },
];
