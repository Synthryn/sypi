import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { createControllerSource } from "sytui";
import { createReactView } from "../presentation/react-bridge.tsx";
import { createProviderLogin } from "./login.tsx";
import type {
  ProviderAuthRequest,
  ProviderAuthResult,
} from "../../../../packages/protocol/src/provider-auth-contract.ts";

for (const presentation of ["Full", "Minimal"] as const) {
  void test(`${presentation} provider login choices mask secrets and preserve billing identity`, async () => {
    const calls: ProviderAuthRequest[] = [];
    let accounts: ProviderAuthResult["accounts"] = [];
    const app = createReactView({
      initialState: 0,
      render: (_state, context) => view.render(context.viewport.columns - 2),
    });
    const view = createProviderLogin({
      async request(request) {
        calls.push(request);
        if (request.action === "api-key")
          accounts = [
            {
              id: "credential-fixture",
              provider: request.account.provider,
              accountId: request.account.accountId,
              model: request.account.model,
              billing: "API billing",
            },
          ];
        if (request.action === "logout") accounts = [];
        if (request.action === "finish")
          accounts = [
            {
              id: "credential-subscription",
              provider: "anthropic",
              accountId: "default",
              model: "fixture-model",
              billing: "subscription",
            },
          ];
        return {
          accounts,
          providers: ["responses", "messages", "deepseek"],
          ...(request.action === "begin"
            ? {
                challenge: {
                  loginId: "fixture-login",
                  url: "https://login.fixture.invalid/authorize?state=fixture-state&redirect_uri=http%3A%2F%2F127.0.0.1%3A24567%2Fauth%2Fcallback",
                  callbackListening: request.account.provider === "openai-codex",
                },
              }
            : {}),
        };
      },
      context: () => presentation,
      refresh: () => app.updateState((revision) => revision + 1),
      changed: async () => {},
    });
    const source = createControllerSource({ source: app, controllers: view.controllers });
    const renderer = testRender(source, {
      viewport: {
        columns: presentation === "Full" ? 110 : 80,
        rows: presentation === "Full" ? 36 : 24,
      },
      actions: view.actions,
    });
    async function click(name: string) {
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      assert.equal(result.ok, true);
      await renderer.user.idle();
    }
    async function fill(label: string, value: string) {
      const result = await renderer.user.clickTarget(
        renderer.screen.getByRole("textbox", { name: label }),
      );
      assert.equal(result.ok, true);
      assert.equal((await renderer.user.fill(value)).ok, true);
      await renderer.user.idle();
    }
    async function open() {
      await view.open();
      await renderer.user.idle();
    }
    try {
      await open();
      await click("API key");
      await fill("Model ID", "fixture-model");
      await fill("API key", "sentinel-native-api-key-private");
      assert.ok(
        !JSON.stringify(renderer.output, (_key, value: unknown) =>
          typeof value === "bigint" ? value.toString() : value,
        ).includes("sentinel-native-api-key-private"),
      );
      await click("Save API key");
      assert.equal(calls.at(-1)?.action, "api-key");
      const saved = calls.at(-1);
      assert.ok(saved?.action === "api-key");
      assert.equal(saved.apiKey, "sentinel-native-api-key-private");
      assert.equal(saved.account.provider, "responses");
      assert.ok(renderer.screen.queryByText(/API billing/));
      await click("Logout responses / default");
      assert.equal(calls.at(-1)?.action, "logout");
      await click("Other providers");
      assert.ok(renderer.screen.queryByText(/deepseek/));
      await fill("Provider ID", "deepseek");
      await fill("API key", "sentinel-other-private-api-key");
      await click("Save API key");
      const other = calls.at(-1);
      assert.ok(other?.action === "api-key");
      assert.equal(other.account.provider, "deepseek");
      await click("Claude subscription");
      await click("Begin browser login");
      const claude = calls.at(-1);
      assert.ok(claude?.action === "begin");
      assert.equal(claude.account.provider, "anthropic");
      assert.ok(renderer.screen.queryByText(/login.fixture.invalid/));
      await fill(
        "Paste code#state or callback URL (optional after callback)",
        "private-code#fixture-state",
      );
      assert.ok(
        !JSON.stringify(renderer.output, (_key, value: unknown) =>
          typeof value === "bigint" ? value.toString() : value,
        ).includes("private-code#fixture-state"),
      );
      await click("Finish login");
      assert.equal(calls.at(-1)?.action, "finish");
      assert.ok(renderer.screen.queryByText(/subscription/));
      await click("ChatGPT");
      await click("Begin browser login");
      const chatgpt = calls.at(-1);
      assert.ok(chatgpt?.action === "begin");
      assert.equal(chatgpt.account.provider, "openai-codex");
      assert.ok(renderer.screen.queryByText(/127\.0\.0\.1:24567\/auth\/callback/));
      await click("Back to model destinations");
      assert.equal(calls.at(-1)?.action, "cancel");
      assert.equal(view.isOpen(), false);
      assert.equal(view.controllers["authSecret"]?.snapshot.value, "");
    } finally {
      assert.equal(renderer.dispose().ok, true);
      source.dispose();
      view.dispose();
    }
  });
}
