import type { AuthInteraction } from "@synthryn/sypi-ai";
import {
  type Component,
  type RenderContext,
  type RenderedRegion,
  setKeybindings,
  type TUI,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type {
  OverlayComponent,
  OverlayFactory,
  OverlayHost,
  OverlayHostOptions,
} from "../src/core/tui/overlay.ts";
import {
  AuthMethodSelectorComponent,
  OAuthSelectorComponent,
} from "../src/modes/interactive/components/oauth-selector.ts";
import { LoginFlow, type LoginFlowHost } from "../src/modes/interactive/login-flow.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

class RecordingOverlayHost implements OverlayHost {
  readonly options: Array<(OverlayHostOptions & { readonly overlay?: boolean }) | undefined> = [];
  private readonly mounted: OverlayComponent[] = [];
  private readonly waiters: Array<(component: OverlayComponent) => void> = [];
  private nextIndex = 0;

  custom<T>(
    factory: OverlayFactory<T>,
    options?: OverlayHostOptions & { readonly overlay?: boolean },
  ): Promise<T> {
    this.options.push(options);
    return new Promise<T>((resolve) => {
      void (async () => {
        const component = await factory(
          { requestRender: () => {} } as TUI,
          theme,
          KeybindingsManager.create(),
          resolve,
        );
        this.mounted.push(component);
        this.waiters.shift()?.(component);
      })();
    });
  }

  next(): Promise<OverlayComponent> {
    const mounted = this.mounted[this.nextIndex];
    if (mounted !== undefined) {
      this.nextIndex += 1;
      return Promise.resolve(mounted);
    }
    return new Promise<OverlayComponent>((resolve) => {
      this.waiters.push((component) => {
        this.nextIndex += 1;
        resolve(component);
      });
    });
  }
}

function loginFlowHarness(onLogin?: (interaction: AuthInteraction) => Promise<void>): {
  readonly flow: LoginFlow;
  readonly mountEditorSurface: ReturnType<typeof vi.fn<(component: Component) => void>>;
  readonly overlay: RecordingOverlayHost;
  readonly restoreEditor: ReturnType<typeof vi.fn<() => void>>;
  readonly showError: ReturnType<typeof vi.fn<(message: string) => void>>;
} {
  const overlay = new RecordingOverlayHost();
  const mountEditorSurface = vi.fn<(component: Component) => void>();
  const restoreEditor = vi.fn<() => void>();
  const showError = vi.fn<(message: string) => void>();
  const modelRuntime = {
    getAvailable: async () => [],
    getProviders: () => [
      {
        id: "openai-codex",
        name: "OpenAI Codex",
        auth: {
          oauth: { name: "OpenAI (ChatGPT Plus/Pro)", login: async () => ({}) },
        },
      },
      {
        id: "openai",
        name: "OpenAI",
        auth: { apiKey: { name: "OpenAI API key", login: async () => ({}) } },
      },
    ],
    getProviderAuthStatus: () => ({ configured: false }),
    isUsingOAuth: () => false,
    login: async (
      _providerId: string,
      _authType: "oauth" | "api_key",
      interaction: AuthInteraction,
    ) => onLogin?.(interaction),
  };
  const host = {
    ui: { requestRender: () => {} } as TUI,
    modelRuntime: () => modelRuntime,
    currentModel: () => undefined,
    setModel: async () => {},
    overlay: () => overlay,
    showStatus: vi.fn<(message: string) => void>(),
    showError,
    mountEditorSurface,
    restoreEditor,
    updateEditorBorderColor: vi.fn<() => void>(),
    updateAvailableProviderCount: vi.fn<() => void>(),
    warnAboutAnthropicSubscriptionAuth: async () => {},
  };
  return {
    flow: new LoginFlow(host as unknown as LoginFlowHost),
    mountEditorSurface,
    overlay,
    restoreEditor,
    showError,
  };
}

function pointerContext(regions: RenderedRegion[]): RenderContext {
  return {
    publish: (region) => regions.push(region),
    offset: (rows, columns = 0) => ({
      publish: (region) =>
        regions.push({ ...region, row: region.row + rows, column: region.column + columns }),
      offset: (nextRows, nextColumns = 0) =>
        pointerContext(regions).offset(rows + nextRows, columns + nextColumns),
    }),
  };
}

describe("OAuthSelectorComponent", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  it("projects provider-owned auth options without provider-specific filtering", () => {
    const providers = [
      {
        id: "anthropic",
        name: "Anthropic",
        auth: {
          oauth: { name: "Anthropic (Claude Pro/Max)", login: async () => ({}) },
          apiKey: { name: "Anthropic API key", login: async () => ({}) },
        },
      },
      {
        id: "google-vertex",
        name: "Google Vertex AI",
        auth: { apiKey: { name: "Google Cloud credentials" } },
      },
    ];
    const modelRuntime = {
      getProviders: () => providers,
      getProviderAuthStatus: () => ({ configured: false }),
      isUsingOAuth: () => false,
    };
    const loginFlow = new LoginFlow({
      modelRuntime: () => modelRuntime,
    } as unknown as LoginFlowHost);

    const apiKeyOptions = loginFlow.getLoginProviderOptions("api_key");
    expect(apiKeyOptions).toMatchObject([
      {
        id: "anthropic",
        name: "Anthropic",
        authType: "api_key",
        method: { name: "Anthropic API key" },
      },
      {
        id: "google-vertex",
        name: "Google Vertex AI",
        authType: "api_key",
        method: { name: "Google Cloud credentials" },
      },
    ]);
    expect(loginFlow.getLoginProviderOptions("oauth")).toMatchObject([
      { id: "anthropic", name: "Anthropic", authType: "oauth" },
    ]);
  });

  it("keeps bare login authentication and provider choices in modal overlays", async () => {
    const { flow, mountEditorSurface, overlay } = loginFlowHarness();

    await flow.handleLoginCommand();
    const authentication = await overlay.next();
    const renderedAuthentication = stripAnsi(authentication.render(80).join("\n"));
    expect(renderedAuthentication).toContain("select authentication method");
    expect(renderedAuthentication).toContain("sign in with an account");
    expect(renderedAuthentication).toContain("use a provider account or subscription");
    expect(renderedAuthentication.match(/enter\/click select/gu)).toHaveLength(1);
    expect(renderedAuthentication).not.toContain("escape/ctrl+c cancel");
    expect(overlay.options[0]?.overlay).toBe(true);
    expect(mountEditorSurface).not.toHaveBeenCalled();

    authentication.handleInput?.("\r");
    const provider = await overlay.next();
    expect(stripAnsi(provider.render(80).join("\n"))).toContain("select provider to configure");
    expect(stripAnsi(provider.render(80).join("\n"))).toContain("OpenAI Codex");
    expect(overlay.options[1]?.overlay).toBe(true);
    const providerOverlayOptions = overlay.options[1]?.overlayOptions;
    const providerGeometry =
      typeof providerOverlayOptions === "function" ? providerOverlayOptions() : undefined;
    expect(providerGeometry).toMatchObject({ width: "90%", maxHeight: "90%" });
    expect(providerGeometry).not.toHaveProperty("fullscreen");
    expect(mountEditorSurface).not.toHaveBeenCalled();

    provider.handleInput?.("\u001b");
    const back = await overlay.next();
    back.handleInput?.("\u001b");
  });

  it.each(["keyboard", "pointer"] as const)(
    "shows provider-owned login methods in a modal with %s selection",
    async (input) => {
      let selected: string | undefined;
      const { flow, mountEditorSurface, overlay, restoreEditor, showError } = loginFlowHarness(
        async (interaction) => {
          selected = await interaction.prompt({
            type: "select",
            message: "Select OpenAI Codex login method:",
            options: [
              { id: "browser", label: "Browser login (default)" },
              { id: "device_code", label: "Device code login (headless)" },
            ],
          });
        },
      );

      const login = flow.handleLoginCommand("openai-codex");
      const method = await overlay.next();
      const rendered = stripAnsi(method.render(80).join("\n"));
      expect(rendered).toContain("Select OpenAI Codex login method:");
      expect(rendered).toContain("Device code login (headless)");
      expect(overlay.options[0]?.overlay).toBe(true);
      expect(mountEditorSurface).toHaveBeenCalledTimes(1);

      if (input === "keyboard") {
        method.handleInput?.("\u001b[B");
        method.handleInput?.("\r");
      } else {
        const regions: RenderedRegion[] = [];
        method.render(20, pointerContext(regions));
        const deviceCode = regions.find((region) => region.id === "auth-method:device_code");
        if (deviceCode === undefined) throw new Error("device code option was not rendered");
        deviceCode.handlePointer({ kind: "activate", column: 0, row: 0 });
      }

      await login;
      expect(selected).toBe("device_code");
      expect(mountEditorSurface).toHaveBeenCalledTimes(1);
      expect(restoreEditor).toHaveBeenCalledTimes(1);
      expect(showError).not.toHaveBeenCalled();
    },
  );

  it("ignores a stale authentication-method click after options change", () => {
    const options = [
      { id: "browser", label: "Browser login" },
      { id: "device_code", label: "Device code login" },
    ];
    const selected: string[] = [];
    const component = new AuthMethodSelectorComponent(
      "select login method",
      options,
      (id) => selected.push(id),
      () => {},
    );
    const regions: RenderedRegion[] = [];
    component.render(80, pointerContext(regions));
    const stale = regions.find((region) => region.id === "auth-method:device_code");
    options.splice(0, 2, { id: "browser", label: "Browser login" });

    stale?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(selected).toEqual([]);
  });

  it("cancels a provider-owned login method modal with escape", async () => {
    const { flow, mountEditorSurface, overlay, restoreEditor, showError } = loginFlowHarness(
      async (interaction) => {
        await interaction.prompt({
          type: "select",
          message: "Select OpenAI Codex login method:",
          options: [{ id: "browser", label: "Browser login (default)" }],
        });
      },
    );

    const login = flow.handleLoginCommand("openai-codex");
    const method = await overlay.next();
    method.handleInput?.("\u001b");
    await login;

    expect(mountEditorSurface).toHaveBeenCalledTimes(1);
    expect(restoreEditor).toHaveBeenCalledTimes(1);
    expect(showError).not.toHaveBeenCalled();
  });

  it("renders an option without compiled auth status as unconfigured", () => {
    const selector = new OAuthSelectorComponent(
      "login",
      [{ id: "google", name: "Google", authType: "api_key", status: undefined }],
      () => {},
      () => {},
    );

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).toContain("unconfigured");
    expect(output).not.toContain("✓ configured");
  });

  it("shows OAuth auth distinctly in the API key selector", () => {
    const selector = new OAuthSelectorComponent(
      "login",
      [
        {
          id: "anthropic",
          name: "Anthropic",
          authType: "api_key",
          status: { type: "oauth", source: "OAuth" },
        },
      ],
      () => {},
      () => {},
    );

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).toContain("subscription configured");
  });

  it("shows environment API key auth as configured", () => {
    const selector = new OAuthSelectorComponent(
      "login",
      [
        {
          id: "openai",
          name: "OpenAI",
          authType: "api_key",
          status: { type: "api_key", source: "OPENAI_API_KEY" },
        },
      ],
      () => {},
      () => {},
    );

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).toContain("✓ env: OPENAI_API_KEY");
    expect(output).not.toContain("unconfigured");
  });

  it("shows models.json API key auth as configured", () => {
    const selector = new OAuthSelectorComponent(
      "login",
      [
        {
          id: "local-proxy",
          name: "local-proxy",
          authType: "api_key",
          status: { type: "api_key", source: "key in models.json" },
        },
      ],
      () => {},
      () => {},
    );

    expect(stripAnsi(selector.render(120).join("\n"))).toContain("✓ key in models.json");
  });

  it("shows models.json command auth as configured", () => {
    const selector = new OAuthSelectorComponent(
      "login",
      [
        {
          id: "op-proxy",
          name: "op-proxy",
          authType: "api_key",
          status: { type: "api_key", source: "command in models.json" },
        },
      ],
      () => {},
      () => {},
    );

    expect(stripAnsi(selector.render(120).join("\n"))).toContain("✓ command in models.json");
  });

  it.each([20, 80, 160])(
    "keeps provider selection equivalent by keyboard and pointer at %i columns",
    (width) => {
      const providers = [
        { id: "alpha", name: "Alpha", authType: "oauth" as const },
        { id: "beta", name: "Beta", authType: "api_key" as const },
      ];
      const keyboardSelections: Array<[string, "oauth" | "api_key"]> = [];
      const keyboard = new OAuthSelectorComponent(
        "login",
        providers,
        (id, authType) => void keyboardSelections.push([id, authType]),
        () => {},
      );
      keyboard.handleInput("\u001b[B");
      keyboard.handleInput("\r");

      const pointerSelections: Array<[string, "oauth" | "api_key"]> = [];
      const pointer = new OAuthSelectorComponent(
        "login",
        providers,
        (id, authType) => void pointerSelections.push([id, authType]),
        () => {},
      );
      const regions: RenderedRegion[] = [];
      const lines = pointer.render(width, pointerContext(regions));
      const beta = regions.find((region) => region.id === "oauth-provider:beta:api_key");
      expect(beta).toBeDefined();
      expect(beta?.activateOnRelease).toBe(true);
      expect(stripAnsi(lines[beta?.row ?? -1] ?? "")).toContain("Beta");
      beta?.handlePointer({ kind: "hover", column: 0, row: 0 });
      beta?.handlePointer({ kind: "activate", column: 0, row: 0 });

      expect(pointerSelections).toEqual(keyboardSelections);
    },
  );

  it("preserves clamped provider and authentication-method navigation", () => {
    const providerSelections: string[] = [];
    const provider = new OAuthSelectorComponent(
      "login",
      [
        { id: "alpha", name: "Alpha", authType: "oauth" },
        { id: "beta", name: "Beta", authType: "api_key" },
      ],
      (id) => void providerSelections.push(id),
      () => {},
    );
    provider.handleInput("\u001b[A");
    provider.handleInput("\r");
    provider.handleInput("\u001b[B");
    provider.handleInput("\u001b[B");
    provider.handleInput("\r");

    const methodSelections: string[] = [];
    const method = new AuthMethodSelectorComponent(
      "method",
      [
        { id: "browser", label: "Browser" },
        { id: "device", label: "Device" },
      ],
      (id) => methodSelections.push(id),
      () => {},
    );
    method.handleInput("k");
    method.handleInput("\r");
    method.handleInput("j");
    method.handleInput("j");
    method.handleInput("\r");

    expect(providerSelections).toEqual(["alpha", "beta"]);
    expect(methodSelections).toEqual(["browser", "device"]);
  });

  it("renders the fullscreen legend responsively from shared bindings", () => {
    const selector = new OAuthSelectorComponent(
      "login",
      [{ id: "alpha", name: "Alpha", authType: "oauth" }],
      () => {},
      () => {},
      undefined,
      { fullscreen: true },
    );

    const wide = stripAnsi(selector.render(120).join("\n"));
    expect(wide).toContain("↑↓/wheel move · type to filter · enter/click configure · esc close");
    for (const width of [20, 80, 120]) {
      const lines = selector.render(width);
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(stripAnsi(lines.join("\n"))).toContain("esc");
    }
  });
});
