import { setKeybindings, visibleWidth } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { persistFirstTimeSetup } from "../src/cli/startup-ui.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import {
  FirstTimeSetupComponent,
  type FirstRunProviderCatalog,
  type FirstRunProviderRoute,
  type FirstTimeSetupResult,
} from "../src/modes/interactive/components/first-time-setup.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const CONFIRM = "\n";
const DOWN = "j";

const catalog: FirstRunProviderCatalog = {
  providers: [
    {
      id: "bundled",
      name: "Bundled provider",
      configured: false,
      authorization: "oauth",
      models: [{ provider: "bundled", model: "local-small" }],
    },
    {
      id: "ready",
      name: "Ready provider",
      configured: true,
      models: [{ provider: "ready", model: "ready-large" }],
    },
  ],
};

function route(
  authorize: FirstRunProviderRoute["authorize"] = async () => {},
  catalogFor: (allowNetwork: boolean) => Promise<FirstRunProviderCatalog> = async () => catalog,
): FirstRunProviderRoute {
  return { authorize, catalog: catalogFor };
}

function component(
  providerRoute: FirstRunProviderRoute,
  onSubmit: (result: FirstTimeSetupResult) => void,
): FirstTimeSetupComponent {
  return new FirstTimeSetupComponent({
    detectedTheme: "dark",
    motionLevel: "none",
    providerRoute,
    onThemePreview: () => undefined,
    onSubmit,
    onCancel: () => undefined,
  });
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function enterProvider(setup: FirstTimeSetupComponent): Promise<void> {
  setup.handleInput(CONFIRM);
  setup.handleInput(CONFIRM);
  setup.handleInput(CONFIRM);
  await settle();
}

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "gu");

function plain(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

function assertNarrow(setup: FirstTimeSetupComponent): void {
  for (const line of setup.render(20)) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
}

describe("first-run provider route", () => {
  beforeEach(() => {
    initTheme("dark");
    setKeybindings(new KeybindingsManager());
  });

  it("continues offline without a network discovery or default model", async () => {
    const reads: boolean[] = [];
    let result: FirstTimeSetupResult | undefined;
    const setup = component(
      route(
        async () => {},
        async (allowNetwork) => {
          reads.push(allowNetwork);
          return catalog;
        },
      ),
      (value) => {
        result = value;
      },
    );

    await enterProvider(setup);
    setup.handleInput(DOWN);
    setup.handleInput(DOWN);
    setup.handleInput(DOWN);
    setup.handleInput(CONFIRM);

    expect(reads).toEqual([false]);
    expect(result).toEqual({ kind: "completed", theme: "dark", shareAnalytics: false });
  });

  it("keeps a failed optional discovery local and exposes retry plus offline choices", async () => {
    const reads: boolean[] = [];
    const setup = component(
      route(
        async () => {},
        async (allowNetwork) => {
          reads.push(allowNetwork);
          if (allowNetwork) throw new Error("network unavailable");
          return catalog;
        },
      ),
      () => undefined,
    );

    await enterProvider(setup);
    setup.handleInput("r");
    await settle();

    const rendered = plain(setup.render(40).join("\n"));
    const compact = rendered.replace(/\s/gu, "");
    expect(reads).toEqual([false, true]);
    expect(rendered).toContain("network unavailable");
    expect(compact).toContain("retryorcontinueoffline");
    expect(compact).toContain("rretrycatalogooffline");
  });

  it("persists a known model only after an explicit valid selection", async () => {
    let result: FirstTimeSetupResult | undefined;
    const setup = component(route(), (value) => {
      result = value;
    });

    await enterProvider(setup);
    setup.handleInput(DOWN);
    setup.handleInput(DOWN);
    setup.handleInput(CONFIRM);
    expect(result).toBeUndefined();
    setup.handleInput(CONFIRM);

    expect(result).toEqual({
      kind: "completed",
      theme: "dark",
      shareAnalytics: false,
      modelSelection: { provider: "bundled", model: "local-small" },
    });
    const settings = SettingsManager.inMemory();
    if (result?.kind !== "completed") throw new Error("expected first-run completion");
    persistFirstTimeSetup(settings, result, () => 123);
    await settings.flush();
    expect(settings.getGlobalSettings()).toMatchObject({
      defaultProvider: "bundled",
      defaultModel: "local-small",
      firstRun: { completedAt: 123, outcome: "completed" },
    });
  });

  it("shows full URL and manual-code authorization without default model writes", async () => {
    let result: FirstTimeSetupResult | undefined;
    const setup = component(
      route(async (_provider, interaction) => {
        interaction.notify({
          type: "auth_url",
          url: "https://login.example.test/authorize?state=long-state-value",
          instructions: "paste a manual code when browser is unavailable",
        });
        const code = await interaction.prompt({
          type: "manual_code",
          message: "paste authorization code",
        });
        if (code !== "manual-code") throw new Error("invalid manual code");
      }),
      (value) => {
        result = value;
      },
    );

    await enterProvider(setup);
    setup.handleInput(DOWN);
    setup.handleInput(CONFIRM);
    setup.handleInput(CONFIRM);
    await settle();
    const before = plain(setup.render(20).join("\n"));
    expect(before.replace(/\s/gu, "")).toContain(
      "https://login.example.test/authorize?state=long-state-value",
    );
    expect(before.replace(/\s/gu, "")).toContain("pasteauthorizationcode");
    for (const line of setup.render(20)) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
    expect(result).toBeUndefined();

    setup.handleInput("manual-code");
    setup.handleInput(CONFIRM);
    await settle();
    expect(result).toBeUndefined();
    setup.handleInput(CONFIRM);
    expect(result).toMatchObject({ modelSelection: { provider: "bundled", model: "local-small" } });
  });

  it("returns authorization failures and unavailable browser launches to actionable board without a model", async () => {
    let result: FirstTimeSetupResult | undefined;
    const browserRoute = route(async (_provider, interaction) => {
      interaction.notify({ type: "auth_url", url: "https://login.example.test/authorize" });
      await new Promise<void>((_resolve, reject) => {
        interaction.signal?.addEventListener(
          "abort",
          () => reject(new Error("authorization cancelled")),
          { once: true },
        );
      });
    });
    const copied: string[] = [];
    const copySetup = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      providerRoute: browserRoute,
      copyText: async (url) => {
        copied.push(url);
      },
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });
    await enterProvider(copySetup);
    copySetup.handleInput(DOWN);
    copySetup.handleInput(CONFIRM);
    copySetup.handleInput(CONFIRM);
    await settle();
    copySetup.handleInput("c");
    await settle();
    expect(copied).toEqual(["https://login.example.test/authorize"]);
    copySetup.dispose();
    const unavailable = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      providerRoute: browserRoute,
      openUrl: async () => Promise.reject(new Error("browser launcher missing")),
      onThemePreview: () => undefined,
      onSubmit: (value) => {
        result = value;
      },
      onCancel: () => undefined,
    });

    await enterProvider(unavailable);
    unavailable.handleInput(DOWN);
    unavailable.handleInput(CONFIRM);
    unavailable.handleInput(CONFIRM);
    await settle();
    unavailable.handleInput("b");
    await settle();
    expect(plain(unavailable.render(40).join("\n"))).toContain("browser unavailable");
    expect(result).toBeUndefined();

    const failed = component(
      route(async () => Promise.reject(new Error("provider service failed"))),
      (value) => {
        result = value;
      },
    );
    await enterProvider(failed);
    failed.handleInput(DOWN);
    failed.handleInput(CONFIRM);
    failed.handleInput(CONFIRM);
    await settle();
    expect(plain(failed.render(80).join("\n")).replace(/\s/gu, "")).toContain(
      "providerservicefailed",
    );
    expect(result).toBeUndefined();
  });

  it("routes keyboard shortcut and pointer offline choice through one completion", async () => {
    const keyboardResults: FirstTimeSetupResult[] = [];
    const keyboard = component(route(), (value) => {
      keyboardResults.push(value);
    });
    await enterProvider(keyboard);
    keyboard.handleInput("o");

    const pointerResults: FirstTimeSetupResult[] = [];
    const pointer = component(route(), (value) => {
      pointerResults.push(value);
    });
    await enterProvider(pointer);
    const rendered = pointer.render(20);
    const row = rendered.findIndex((line) => plain(line).includes("continue offline"));
    if (row < 0) throw new Error("offline row missing");
    pointer.inputLayer.handleInput({
      type: "pointer",
      action: "press",
      button: 0,
      column: 0,
      row,
      rawButton: 0,
      data: "\x1b[<0;1;1M",
    });
    expect(keyboardResults).toEqual([{ kind: "completed", theme: "dark", shareAnalytics: false }]);
    expect(pointerResults).toEqual(keyboardResults);
  });

  it("keeps product copy and every provider route within twenty columns", async () => {
    const setup = component(route(), () => undefined);

    expect(plain(setup.render(80).join("\n"))).toContain("welcome to sypi");
    setup.handleInput(CONFIRM);
    assertNarrow(setup);
    setup.handleInput(CONFIRM);
    assertNarrow(setup);
    setup.handleInput(CONFIRM);
    await settle();
    assertNarrow(setup);
    expect(plain(setup.render(80).join("\n"))).toContain("known model, or an offline start");

    setup.handleInput(CONFIRM);
    assertNarrow(setup);
    setup.handleInput(CONFIRM);
    assertNarrow(setup);

    const authorization = component(
      route(async (_provider, interaction) => {
        interaction.notify({ type: "auth_url", url: "https://login.example.test/authorize" });
        await new Promise<void>((_resolve, reject) => {
          interaction.signal?.addEventListener(
            "abort",
            () => reject(new Error("authorization cancelled")),
            { once: true },
          );
        });
      }),
      () => undefined,
    );
    await enterProvider(authorization);
    authorization.handleInput(DOWN);
    authorization.handleInput(CONFIRM);
    authorization.handleInput(CONFIRM);
    await settle();
    assertNarrow(authorization);
    authorization.dispose();
  });
});
