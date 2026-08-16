import { setKeybindings, visibleWidth } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { builtinProviders } from "../../ai/src/providers/all.ts";
import { persistFirstTimeSetup } from "../src/cli/startup-ui.ts";
import {
  createFirstRunProviderRoute,
  firstRunProviderCatalog,
} from "../src/core/first-run-provider-route.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import {
  FirstTimeSetupComponent,
  type FirstRunAuthorization,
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

/** Notices wrap across rendered rows; assertions compare whitespace-free text. */
function compactFrame(setup: FirstTimeSetupComponent): string {
  return plain(setup.render(80).join("\n")).replace(/\s/gu, "");
}

/** Never a usable credential: the wizard must not be able to spend it. */
const UNUSABLE_KEY = "not-a-real-key";

function connectCatalog(
  authorization: FirstRunAuthorization,
  configured: boolean,
): FirstRunProviderCatalog {
  return {
    providers: [
      {
        id: "connect",
        name: "Example provider",
        configured,
        authorization,
        models: [{ provider: "connect", model: "example-small" }],
      },
    ],
  };
}

/**
 * Walk to the authorization scene for the single connectable provider. The
 * catalog reports the provider as unconfigured until `configuredAfter` applies
 * to the reload that follows a completed authorization.
 */
async function beginAuthorization(
  authorization: FirstRunAuthorization,
  configuredAfter: boolean,
  authorize: FirstRunProviderRoute["authorize"],
): Promise<FirstTimeSetupComponent> {
  let reads = 0;
  const setup = component(
    route(authorize, async () => {
      reads += 1;
      return connectCatalog(authorization, configuredAfter && reads > 1);
    }),
    () => undefined,
  );
  await enterProvider(setup);
  setup.handleInput(DOWN);
  setup.handleInput(CONFIRM);
  setup.handleInput(CONFIRM);
  await settle();
  return setup;
}

describe("first-run provider route", () => {
  beforeEach(() => {
    initTheme("dark");
    setKeybindings(new KeybindingsManager());
  });

  it("offers Anthropic subscription setup from the native catalog before credentials exist", () => {
    const providers = builtinProviders();
    const runtime: Parameters<typeof firstRunProviderCatalog>[0] = {
      getAvailableSnapshot: () => [],
      getModels: (providerId) =>
        providers.find((provider) => provider.id === providerId)?.getModels() ?? [],
      getProvider: (providerId) => providers.find((provider) => provider.id === providerId),
      getProviders: () => providers,
      refresh: async () => ({ aborted: false, errors: new Map() }),
      login: async () => {
        throw new Error("not called while building the catalog");
      },
    };

    const providerCatalog = firstRunProviderCatalog(runtime);
    const anthropic = providerCatalog.providers.find((provider) => provider.id === "anthropic");
    const deepseek = providerCatalog.providers.find((provider) => provider.id === "deepseek");
    const openrouter = providerCatalog.providers.find((provider) => provider.id === "openrouter");

    expect(anthropic).toMatchObject({
      name: "Anthropic",
      configured: false,
      authorization: "oauth",
      authorizations: ["api_key", "oauth"],
    });
    expect(anthropic?.models.some((model) => model.model === "claude-haiku-4-5")).toBe(true);
    expect(deepseek).toMatchObject({ name: "DeepSeek", authorizations: ["api_key"] });
    expect(openrouter).toMatchObject({
      name: "OpenRouter",
      authorizations: ["api_key", "oauth"],
    });
  });

  it("searches the configured provider list by name", async () => {
    const searchableCatalog: FirstRunProviderCatalog = {
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          configured: true,
          authorizations: ["api_key"],
          models: [{ provider: "deepseek", model: "deepseek-v4-flash" }],
        },
        {
          id: "openrouter",
          name: "OpenRouter",
          configured: true,
          authorizations: ["api_key", "oauth"],
          models: [{ provider: "openrouter", model: "deepseek/deepseek-v4-flash" }],
        },
      ],
    };
    const setup = component(
      route(
        async () => {},
        async () => searchableCatalog,
      ),
      () => undefined,
    );

    await enterProvider(setup);
    setup.handleInput(CONFIRM);
    setup.handleInput("/");
    setup.handleInput("deepseek");

    const rendered = plain(setup.render(80).join("\n"));
    expect(rendered).toContain("DeepSeek");
    expect(rendered).not.toContain("OpenRouter");
    setup.dispose();
  });

  it("honors the selected API-key method when a provider also supports browser sign-in", async () => {
    const loginTypes: string[] = [];
    const providers = builtinProviders();
    const runtime: Parameters<typeof createFirstRunProviderRoute>[0] = {
      getAvailableSnapshot: () => [],
      getModels: (providerId) =>
        providers.find((provider) => provider.id === providerId)?.getModels() ?? [],
      getProvider: (providerId) => providers.find((provider) => provider.id === providerId),
      getProviders: () => providers,
      refresh: async () => ({ aborted: false, errors: new Map() }),
      login: async (_provider, type) => {
        loginTypes.push(type);
        return { type: "api_key", key: "placeholder" };
      },
    };

    await createFirstRunProviderRoute(runtime).authorize(
      "anthropic",
      {
        prompt: async () => "",
        notify: () => undefined,
      },
      "api_key",
    );

    expect(loginTypes).toEqual(["api_key"]);
  });

  it("returns to provider choices when authorization is cancelled", async () => {
    const setup = await beginAuthorization("api_key", false, async (_provider, interaction) => {
      const signal = interaction.signal;
      if (signal === undefined) throw new Error("test authorization signal missing");
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    });

    setup.handleInput("\x1b");
    await settle();

    expect(plain(setup.render(60).join("\n"))).toContain("setup · connect a provider");
    setup.dispose();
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
    expect(result).toEqual({ kind: "completed", theme: "synthryn", shareAnalytics: true });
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
      theme: "synthryn",
      shareAnalytics: true,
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

  it("calls a stored api key unverified instead of connected", async () => {
    const submitted: string[] = [];
    const setup = await beginAuthorization("api_key", true, async (_provider, interaction) => {
      submitted.push(await interaction.prompt({ type: "secret", message: "enter api key" }));
    });

    setup.handleInput(UNUSABLE_KEY);
    setup.handleInput(CONFIRM);
    await settle();
    await settle();

    const rendered = compactFrame(setup);
    expect(submitted).toEqual([UNUSABLE_KEY]);
    expect(rendered).toContain("apikeysavedforExampleprovider");
    expect(rendered).toContain("unverifieduntilthefirstrequest");
    expect(rendered).not.toContain("connected");
    expect(rendered).not.toContain(UNUSABLE_KEY);
  });

  it("shows API key as an explicit provider setup choice", async () => {
    let selected: FirstRunAuthorization | undefined;
    const dualCatalog: FirstRunProviderCatalog = {
      providers: [
        {
          id: "connect",
          name: "Example provider",
          configured: false,
          authorization: "oauth",
          authorizations: ["api_key", "oauth"],
          models: [{ provider: "connect", model: "example-small" }],
        },
      ],
    };
    const setup = component(
      route(
        async (_provider, _interaction, authorization) => {
          selected = authorization;
        },
        async () => dualCatalog,
      ),
      () => undefined,
    );

    await enterProvider(setup);
    setup.handleInput(DOWN);
    setup.handleInput(CONFIRM);
    expect(plain(setup.render(80).join("\n"))).toContain("Example provider · API key");
    setup.handleInput(CONFIRM);
    await settle();

    expect(selected).toBe("api_key");
  });

  it("calls an oauth exchange signed in because the provider answered it", async () => {
    const setup = await beginAuthorization("oauth", true, async () => {});
    await settle();

    const rendered = compactFrame(setup);
    expect(rendered).toContain("signedintoExampleprovider");
    expect(rendered).not.toContain("connected");
  });

  it("reports a login that left no usable credential instead of claiming access", async () => {
    const setup = await beginAuthorization("api_key", false, async (_provider, interaction) => {
      await interaction.prompt({ type: "secret", message: "enter api key" });
    });

    setup.handleInput(UNUSABLE_KEY);
    setup.handleInput(CONFIRM);
    await settle();
    await settle();

    const rendered = compactFrame(setup);
    expect(rendered).toContain("reportsnousablecredential");
    expect(rendered).not.toContain("connected");
    expect(rendered).not.toContain(UNUSABLE_KEY);
  });

  it("reports the authorization failure it got rather than a guessed cause", async () => {
    const setup = await beginAuthorization("api_key", true, async () =>
      Promise.reject(new Error("unauthorized: credential rejected")),
    );

    const rendered = compactFrame(setup);
    expect(rendered).toContain("authorizationfailed:unauthorized:credentialrejected");
    expect(rendered).not.toContain("withoutadefaultmodel");
    expect(rendered).not.toContain("connected");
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
    const row = rendered.findIndex((line) => plain(line).includes("continue"));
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
    expect(keyboardResults).toEqual([
      { kind: "completed", theme: "synthryn", shareAnalytics: true },
    ]);
    expect(pointerResults).toEqual(keyboardResults);
  });

  it("masks secret prompt input while text prompt input stays visible", async () => {
    const submitted: string[] = [];
    const secretSetup = component(
      route(async (_provider, interaction) => {
        submitted.push(await interaction.prompt({ type: "secret", message: "enter api key" }));
      }),
      () => undefined,
    );
    await enterProvider(secretSetup);
    secretSetup.handleInput(DOWN);
    secretSetup.handleInput(CONFIRM);
    secretSetup.handleInput(CONFIRM);
    await settle();
    secretSetup.handleInput("sk-secret");
    const masked = plain(secretSetup.render(60).join("\n"));
    expect(masked).not.toContain("sk-secret");
    expect(masked).toContain(`> ${"•".repeat("sk-secret".length)}`);
    secretSetup.handleInput(CONFIRM);
    await settle();
    expect(submitted).toEqual(["sk-secret"]);

    const textSetup = component(
      route(async (_provider, interaction) => {
        await interaction.prompt({ type: "text", message: "enter account id" });
      }),
      () => undefined,
    );
    await enterProvider(textSetup);
    textSetup.handleInput(DOWN);
    textSetup.handleInput(CONFIRM);
    textSetup.handleInput(CONFIRM);
    await settle();
    textSetup.handleInput("acct-42");
    expect(plain(textSetup.render(60).join("\n"))).toContain("> acct-42");
  });

  it("offers the copy-URL legend only when an authorization URL is on screen", async () => {
    const noUrl = component(
      route(async (_provider, interaction) => {
        await interaction.prompt({ type: "secret", message: "enter api key" });
      }),
      () => undefined,
    );
    await enterProvider(noUrl);
    noUrl.handleInput(DOWN);
    noUrl.handleInput(CONFIRM);
    noUrl.handleInput(CONFIRM);
    await settle();
    const withoutUrl = plain(noUrl.render(60).join("\n"));
    expect(withoutUrl).toContain("enter submit  esc close");
    expect(withoutUrl).not.toContain("copy URL");

    const withUrl = component(
      route(async (_provider, interaction) => {
        interaction.notify({ type: "auth_url", url: "https://login.example.test/authorize" });
        await interaction.prompt({ type: "manual_code", message: "paste authorization code" });
      }),
      () => undefined,
    );
    await enterProvider(withUrl);
    withUrl.handleInput(DOWN);
    withUrl.handleInput(CONFIRM);
    withUrl.handleInput(CONFIRM);
    await settle();
    expect(plain(withUrl.render(60).join("\n"))).toContain(
      "ctrl+c copy URL  enter submit  esc close",
    );
  });

  it("windows a long provider list and keeps the legend within a short viewport", async () => {
    const bigCatalog: FirstRunProviderCatalog = {
      providers: Array.from({ length: 32 }, (_, index) => ({
        id: `p${index + 1}`,
        name: `provider ${String(index + 1).padStart(2, "0")}`,
        configured: true,
        models: [{ provider: `p${index + 1}`, model: "m" }],
      })),
    };
    const setup = component(
      route(
        async () => {},
        async () => bigCatalog,
      ),
      () => undefined,
    );
    await enterProvider(setup);
    setup.handleInput(CONFIRM);
    const originalRows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    Object.defineProperty(process.stdout, "rows", { value: 20, configurable: true });
    try {
      let lines = setup.render(40);
      expect(lines.length).toBeLessThanOrEqual(20);
      let text = plain(lines.join("\n"));
      expect(text).toContain("provider 01");
      expect(text).toContain("(1/32)");
      expect(plain(lines.at(-1) ?? "")).toContain("esc back");
      expect(text).toContain("●");

      for (let press = 0; press < 30; press += 1) setup.handleInput(DOWN);
      lines = setup.render(40);
      expect(lines.length).toBeLessThanOrEqual(20);
      text = plain(lines.join("\n"));
      expect(text).toContain("provider 31");
      expect(text).not.toContain("provider 01");
      expect(text).toContain("(31/32)");
      expect(plain(lines.at(-1) ?? "")).toContain("esc back");
    } finally {
      if (originalRows === undefined) {
        delete (process.stdout as { rows?: number }).rows;
      } else {
        Object.defineProperty(process.stdout, "rows", originalRows);
      }
    }
  });

  it("fills the step indicator monotonically through authorization", async () => {
    const setup = component(
      route(async (_provider, interaction) => {
        const code = await interaction.prompt({ type: "manual_code", message: "paste code" });
        if (code !== "ok") throw new Error("invalid code");
      }),
      () => undefined,
    );
    await enterProvider(setup);
    expect(plain(setup.render(20).join("\n"))).toContain("3/6");
    setup.handleInput(DOWN);
    setup.handleInput(CONFIRM);
    expect(plain(setup.render(20).join("\n"))).toContain("4/6");
    setup.handleInput(CONFIRM);
    await settle();
    expect(plain(setup.render(20).join("\n"))).toContain("5/6");
    setup.handleInput("ok");
    setup.handleInput(CONFIRM);
    await settle();
    expect(plain(setup.render(20).join("\n"))).toContain("6/6");
  });

  it("keeps product copy and every provider route within twenty columns", async () => {
    const setup = component(route(), () => undefined);

    expect(plain(setup.render(80).join("\n"))).toContain("sypi");
    setup.handleInput(CONFIRM);
    assertNarrow(setup);
    setup.handleInput(CONFIRM);
    assertNarrow(setup);
    setup.handleInput(CONFIRM);
    await settle();
    assertNarrow(setup);
    expect(plain(setup.render(80).join("\n"))).toContain(
      "add an API key, pick a model, or start offline",
    );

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
