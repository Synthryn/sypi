import { afterEach, expect, it, vi } from "vitest";
import { render } from "@synthryn/sytui/testing";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../apps/sypi/src/theme/context.tsx";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { useShortcut } from "../../../../apps/sypi/src/ui/shortcut.ts";

const reply = vi.hoisted(() => ({ protocol: undefined as string | undefined }));
// The running app's view of its terminal, which changes when the terminal answers.
vi.mock(import("@synthryn/sytui"), async (original) => {
  const real = await original();
  return {
    ...real,
    useEnvironment: () => {
      const guessed = real.detectEnvironment();
      return reply.protocol === undefined
        ? guessed
        : ({
            ...guessed,
            keyboardProtocol: { ...guessed.keyboardProtocol, value: reply.protocol },
          } as typeof guessed);
    },
  };
});
afterEach(() => vi.unstubAllEnvs());

const Hint = () => <span>newline: {useShortcut("composer.newline", ["ctrl+j"])}</span>;

it("names Shift+Enter once the terminal itself says it can send it, whatever its name suggests", async () => {
  vi.stubEnv("TERM_PROGRAM", "Apple_Terminal");
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("TMUX", "");
  const theme = buildCatalog(builtinThemes()).themes[0];
  if (theme === undefined) throw new Error("no theme");
  const actions = shippedActionRegistry();
  actions.provide({ id: "composer.newline", run: () => undefined });
  const environment = {
    theme,
    config: testConfig(),
    actions,
    graphics: false,
  };
  const tree = () => (
    <EnvironmentProvider value={environment}>
      <Hint />
    </EnvironmentProvider>
  );
  const view = await render(tree(), { columns: 60, rows: 3 });
  try {
    expect(view.frame()).toMatch(/newline: .*J/u);
    reply.protocol = "kitty";
    await view.rerender(tree());
    expect(view.frame()).toMatch(/newline: .*Enter/u);
  } finally {
    await view.unmount();
  }
});
