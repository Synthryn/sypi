// Sign-in (/login, /logout) and the helpers the models, onboarding and settings scenarios share.
// Every provider call goes to a local fake: the fake model (fixture) or the fake Anthropic endpoint below.
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, highlightedRows } from "../lib/expect.mjs";
import { startFakeKeyed } from "../lib/fake-keyed.mjs";

/** The `state` the sign-in address carries: the preload makes every random byte 7. */
export const STATE = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";

/** Launch and wait until the composer takes typing. */
export async function ready(t, opts) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  await app.expectStable();
  return app;
}

/** Launches with the key check answered by a local fake, runs `body` on the app, and stops the fake. */
export async function withKeyed(t, body) {
  const fake = await startFakeKeyed();
  try {
    return await body(await ready(t, { env: fake.env }));
  } finally {
    fake.close();
  }
}

/** Types a slash command into the composer and runs it. */
export async function command(app, text) {
  await app.expectStable();
  await app.type(text);
  await app.waitFor(text);
  await app.press("Enter");
}

/** Types into the open field once the screen has settled (focus lands a beat after a sheet opens). */
export async function typeInto(app, text) {
  await app.expectStable();
  await app.type(text);
}

/** The text of the screen rows, joined. */
export const textOf = async (app) => (await app.screen()).text.join("\n");

/**
 * A fake Anthropic: the OAuth token endpoint and the models list. A preload rewrites the
 * https://console|api.anthropic.com fetches to it, and fixes the random bytes so the sign-in
 * address's `state` is known (STATE). Use `fake.env` as the `env` of `t.launch`.
 */
export async function startFakeAnthropic(t, { models } = {}) {
  let mode = "ok";
  // Effort levels as the real listing reports them; since e32e8768f the app reads them from the listing.
  const list = models ?? [
    ["claude-sonnet-4-6", "Claude Sonnet 4.6", ["low", "medium", "high"]],
    ["claude-opus-4-6", "Claude Opus 4.6", ["low", "medium", "high", "max"]],
  ];
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/v1/oauth/token")) {
      if (mode === "ok")
        return res.end(
          JSON.stringify({ access_token: "at-fake", refresh_token: "rt-fake", expires_in: 3600 }),
        );
      res.statusCode = Number(mode);
      return res.end(JSON.stringify({ error: "invalid_grant" }));
    }
    if (req.url.startsWith("/v1/models"))
      return res.end(
        JSON.stringify({
          data: list.map(([id, display_name, efforts = []]) => ({
            id,
            display_name,
            max_input_tokens: 200000,
            max_tokens: 64000,
            capabilities: {
              image_input: { supported: true },
              effort: {
                supported: efforts.length > 0,
                ...Object.fromEntries(efforts.map((level) => [level, { supported: true }])),
              },
            },
          })),
        }),
      );
    res.statusCode = 404;
    return res.end("{}");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  const preload = join(mkdtempSync("/private/tmp/sa-"), "preload.mjs");
  writeFileSync(
    preload,
    `const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const m = /^https:\\/\\/(console|api)\\.anthropic\\.com(\\/.*)$/.exec(url);
  return real(m ? "http://127.0.0.1:${server.address().port}" + m[2] : input, init);
};
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
crypto.randomBytes = (n) => Buffer.alloc(n, 7);
syncBuiltinESMExports();
`,
  );
  return {
    env: { NODE_OPTIONS: `--import ${preload}` },
    /** "ok" or an HTTP status ("401", "500", ...) the token endpoint answers with. */
    setMode: (next) => {
      mode = next;
    },
    close: () => server.close(),
  };
}

/** Opens /login and picks the Anthropic row, up to its form. */
export async function openAnthropicForm(app) {
  await command(app, "/login");
  await app.waitFor("Anthropic subscription");
  await app.expectStable();
  await app.clickId("provider-row-anthropic:oauth");
  await app.waitFor("Start sign-in");
  await app.expectStable();
}

/** From the form to the waiting step: address and code field are up. */
export async function startAnthropic(app) {
  await app.clickId("login-start");
  await app.waitFor("Paste it here");
  await app.expectStable();
}

/** Pastes `code#state` into the clicked code field and waits for it to show. */
export async function pasteCode(app, code = "abc") {
  await app.clickId("login-field-code");
  await app.paste(`${code}#${STATE}`);
  await app.waitFor(`${code}#`);
}

/** Signs in to the fake Anthropic completely and leaves on the success state. */
export async function signInAnthropic(app) {
  await openAnthropicForm(app);
  await startAnthropic(app);
  await pasteCode(app);
  await app.clickId("login-finish");
  await app.waitFor(/Signed in to Anthropic/u, { timeoutMs: 20000 });
}

/** Signs in to an API-key provider (by its list name) with a typed key; leaves on the success state. */
export async function signInKey(app, provider, search, key = "sk-e2e-key", rowId) {
  await command(app, "/login");
  await app.waitFor("Search providers");
  await typeInto(app, search);
  await app.waitFor(provider);
  if (rowId) await app.clickId(rowId);
  else await app.press("Down", "Enter");
  await app.waitFor("Save key");
  await typeInto(app, key);
  await app.waitFor("*".repeat(4));
  await app.press("Enter");
  await app.waitFor(/Signed in to/u, { timeoutMs: 20000 });
}

/** Rows of the sheet list region that are highlighted (selection or hover). */
export async function listHighlights(app, from = "Providers") {
  const screen = await app.screen({ cells: true });
  const top = (await app.find(from))[0]?.row ?? 8;
  return {
    screen,
    rows: highlightedRows(screen, {
      top: top + 1,
      bottom: screen.rows - 3,
      left: screen.cols < 60 ? 1 : 18,
      right: 100,
    }),
  };
}

export default [
  {
    id: "signin.login-api-key",
    area: "signin",
    title:
      "/login with an API-key provider: visible key box, masked paste, empty-key error, success state with Continue",
    run: (t) =>
      withKeyed(t, async (app) => {
        await command(app, "/login");
        await t.step("provider list is up with a search box", () =>
          app.waitFor("Search providers"),
        );
        await typeInto(app, "xai");
        await app.waitFor("xAI");
        await app.press("Down", "Enter");
        await t.step("the form asks for a key in a visible box", async () => {
          await app.waitFor("API key");
          await app.waitFor("Save key");
          const screen = await app.screen();
          const label = (await app.find("API key"))[0];
          const box = screen.text.slice(label.row + 1, label.row + 4).join("\n");
          expect(/[╭│]/u.test(box), `no text-box border under the API key label:\n${box}`);
        });
        await t.step("saving an empty key says what is wrong", async () => {
          await app.clickId("login-save");
          await app.waitFor(/Enter the key/u);
        });
        await t.step("a key the provider refuses is not saved and says why", async () => {
          await app.clickId("login-field-key");
          await app.paste("sk-bad");
          await app.waitFor(/\*{6}/u);
          await app.clickId("login-save");
          await app.waitFor(/rejected the key \(HTTP 401\)/u, { timeoutMs: 20000 });
          expect(!/Signed in to/u.test(await textOf(app)), "a refused key signed in");
          await app.press(
            "Backspace",
            "Backspace",
            "Backspace",
            "Backspace",
            "Backspace",
            "Backspace",
          );
          await app.waitGone(/\*{4}/u);
        });
        await t.step("a clicked key field takes a bracketed paste, masked", async () => {
          const label = (await app.find("API key"))[0];
          await app.clickId("login-field-key");
          await app.paste("sk-pasted-secret");
          await app.waitFor(/\*{6,}/u, { timeoutMs: 5000 });
          const text = await textOf(app);
          expect(!text.includes("sk-pasted-secret"), "the key is shown in the clear");
          expect(label !== undefined, "label vanished");
        });
        await t.step("Save key ends on a success state with Continue", async () => {
          await app.clickId("login-save");
          await app.waitFor(/Signed in to xAI/u, { timeoutMs: 20000 });
          await app.waitFor("Continue");
          await app.waitFor("Start on a model");
          await app.waitId("login-listed-e2e-model-one");
          expect(!(await textOf(app)).includes("sk-pasted-secret"), "key leaked onto the screen");
        });
      }),
  },
  {
    id: "signin.custom-endpoint",
    area: "signin",
    title:
      "/login Custom endpoint: the URL field and Sign in button say what they are, and an https host is asked about before anything is sent",
    async run(t) {
      const app = await ready(t);
      await command(app, "/login");
      await app.waitFor("Search providers");
      await typeInto(app, "custom");
      await app.waitFor("Custom endpoint");
      await app.press("Down", "Enter");
      await t.step("the form names the URL field and offers Sign in", async () => {
        await app.waitFor("Endpoint URL");
        await app.waitFor("Sign in");
        const text = await textOf(app);
        expect(!text.includes("Account setting"), `a raw setting name is shown:\n${text}`);
        expect(
          !text.includes("Save key"),
          "a custom endpoint saves no key, but the button says so",
        );
      });
      await t.step("an https URL asks before sending prompts to that host", async () => {
        await app.clickId("login-field-url");
        await app.type("https://models.example.com/v1/chat/completions");
        await app.clickId("login-save");
        await app.waitFor("models.example.com?");
        await app.waitFor("Allow");
        await app.waitFor("Cancel");
      });
      await t.step("Esc closes the dialog and nothing was sent", async () => {
        await app.press("Esc");
        await app.waitGone("Sign in to Custom endpoint");
      });
    },
  },
  {
    id: "signin.login-oauth",
    area: "signin",
    title:
      "/login browser flow (fake token endpoint): address box with copy button, clickable and pasteable code field, HTTP class on failure, success state",
    async run(t) {
      const fake = await startFakeAnthropic(t);
      try {
        const app = await ready(t, { env: fake.env });
        await t.step("open the Anthropic form and start", async () => {
          await openAnthropicForm(app);
          await startAnthropic(app);
        });
        await t.step("the address is shown with a copy button, code field is a box", async () => {
          const text = await textOf(app);
          expect(
            /Address/u.test(text) && text.includes("claude.ai/oauth/authorize"),
            "no address shown",
          );
          expect((await app.find("⧉")).length > 0, "no copy button next to the address");
          const label = (await app.find("Code or final address"))[0];
          const box = (await app.screen()).text.slice(label.row + 1, label.row + 4).join("\n");
          expect(/[╭│]/u.test(box), `code field has no visible box:\n${box}`);
        });
        await t.step("a mouse click focuses the code field and a paste shows", async () => {
          await pasteCode(app, "badcode");
        });
        await t.step(
          "a 401 from the token endpoint says HTTP 401, not 'details withheld'",
          async () => {
            fake.setMode("401");
            await app.clickId("login-finish");
            await app.waitFor(/Provider token exchange failed/u, { timeoutMs: 20000 });
            const text = await textOf(app);
            expect(/401/u.test(text), "the failure does not name the HTTP status");
            expect(!/withheld/u.test(text), "details withheld");
            expect(text.includes("badcode#"), "the pasted code vanished after the failure");
          },
        );
        await t.step(
          "a retry once the endpoint works succeeds or still names its reason",
          async () => {
            fake.setMode("ok");
            await app.clickId("login-finish");
            // The 401 is still on screen until the retry starts; only its going proves the click took.
            await app.waitGone(/Provider token exchange failed/u, { timeoutMs: 20000 });
            await app.waitFor(/Signed in to Anthropic|Login expired|Provider (login|token)/u, {
              timeoutMs: 20000,
            });
            await app.expectStable();
            const text = await textOf(app);
            expect(!/withheld/u.test(text), "the retry fails with 'details withheld'");
            // The code is single-use by design: a readable "expired" reason is as good as success.
            expect(
              /Signed in to Anthropic|Login expired or unavailable; start\s+sign-in\s+again/u.test(
                text,
              ),
              `the retry neither signed in nor gave a readable reason:\n${text}`,
            );
          },
        );
      } finally {
        fake.close();
      }
    },
  },
  {
    id: "signin.login-multiple",
    area: "signin",
    title:
      "Continue after a sign-in closes the sheet, and /login again signs in a second provider next to the first",
    run: (t) =>
      withKeyed(t, async (app) => {
        await t.step("sign in to xAI", () =>
          signInKey(app, "xAI", "xai", undefined, "provider-row-xai:api-key"),
        );
        await t.step("Continue closes the sheet and /login lists the account", async () => {
          await app.clickId("login-continue");
          await app.waitGone("Signed in to");
          await app.waitFor("Message SyPi");
          await command(app, "/login");
          await app.waitFor("Search providers");
          await app.waitFor(/Sign out of xAI/u);
        });
        await t.step("sign in to a second provider", async () => {
          await typeInto(app, "deepseek");
          await app.waitFor("DeepSeek");
          await app.press("Down", "Enter");
          await app.waitFor("Save key");
          await typeInto(app, "sk-second");
          await app.waitFor(/\*{4}/u);
          await app.press("Enter");
          await app.waitFor(/Signed in to DeepSeek/u, { timeoutMs: 20000 });
          await app.clickId("login-continue");
          await app.waitFor("Message SyPi");
          await command(app, "/login");
          await app.waitFor("Search providers");
          await app.waitId("provider-signout-xai:api-key:xai");
          await app.waitId("provider-signout-deepseek:api-key:deepseek");
        });
      }),
  },
  {
    id: "signin.provider-list",
    area: "signin",
    title:
      "Provider list: search filters, arrow keys scroll the selection into view, hover moves the highlight, Esc leaves the search",
    async run(t) {
      const app = await ready(t);
      await command(app, "/login");
      await app.waitFor("Providers");
      await app.expectStable();
      await t.step("search filters the list", async () => {
        await app.type("moon");
        await app.waitFor("Moonshot");
        await app.waitFor((s) => !s.text.join("\n").includes("DeepSeek"));
        await app.press("Backspace", "Backspace", "Backspace", "Backspace");
        await app.waitFor("DeepSeek");
        // the signed-in row returns with the list and moves every row under it; aim only after it is back
        await app.waitFor("Sign out of LM Studio");
      });
      await t.step("hovering a row moves the highlight to it", async () => {
        const hit = await app.locate("DeepSeek");
        await app.hoverId("provider-row-deepseek:api-key");
        await app.expectStable();
        const { rows } = await listHighlights(app);
        expect(rows.length > 0, "hovering highlights nothing");
        expect(
          rows.includes(hit.row) || rows.includes(hit.row + 1),
          `highlight is on rows ${rows.join(", ")}, not on the hovered DeepSeek row ${hit.row}`,
        );
        const anthropic = (await app.find("Anthropic subscription"))[0];
        expect(
          !rows.includes(anthropic.row),
          "Anthropic stays highlighted while hovering DeepSeek",
        );
      });
      await t.step("arrow Down keeps the selected row on screen", async () => {
        for (let i = 0; i < 30; i += 1) await app.press("Down");
        await app.expectStable();
        const { rows } = await listHighlights(app);
        expect(
          rows.length > 0,
          "after 30 Down presses no row is highlighted: the selection scrolled out of view",
        );
      });
      await t.step("Esc leaves the sheet from the search field", async () => {
        await app.press("Esc");
        await app.waitGone("Search providers", { timeoutMs: 3000 });
      });
    },
  },
  {
    id: "signin.logout",
    area: "signin",
    title: "/logout and /signout list signed-in accounts and signing out removes the account",
    run: (t) =>
      withKeyed(t, async (app) => {
        await t.step("sign in to xAI, then close", async () => {
          await signInKey(app, "xAI", "xai", undefined, "provider-row-xai:api-key");
          await app.clickId("modal-close");
          await app.waitFor("Message SyPi");
        });
        await t.step("/logout lists the account to sign out of", async () => {
          await command(app, "/logout");
          await app.waitFor(/Sign out of xAI/u);
        });
        await t.step("choosing it signs out", async () => {
          await app.clickId("provider-signout-xai:api-key:xai");
          await app.waitFor(/Signed out/u, { timeoutMs: 20000 });
        });
        await t.step("the alias /signout opens the same list", async () => {
          await app.clickId("modal-close");
          await app.waitFor("Message SyPi");
          await command(app, "/signout");
          await app.waitFor("Search providers");
          expect(!/Sign out of xAI/u.test(await textOf(app)), "xAI is still signed in");
        });
      }),
  },
  {
    id: "signin.account-model",
    area: "signin",
    title: "Form fields: the subscription sign-in form has no account-name box and no model list",
    async run(t) {
      const fake = await startFakeAnthropic(t);
      try {
        const app = await ready(t, { env: fake.env });
        await openAnthropicForm(app);
        await t.step(
          "the form names no account: the account takes its provider's name",
          async () => {
            await app.waitIdGone("login-field-account");
            expect(!(await textOf(app)).includes("Account name"), "an Account name box is shown");
          },
        );
        // c1fdbd2be: a subscription has no model list before sign-in; it starts on the provider's default.
        await t.step(
          "the form names when the model is chosen instead of listing models",
          async () => {
            await app.waitId("login-model-after");
            await app.waitFor("You choose a model after sign-in;");
            await app.waitIdGone("login-model");
          },
        );
      } finally {
        fake.close();
      }
    },
  },
];
