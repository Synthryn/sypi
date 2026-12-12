import { afterEach, describe, expect, it } from "vitest";
import type {
  PluginSecretRow,
  PluginSecretsSource,
} from "../../../../../apps/sypi/src/runtime/plugin-secrets.ts";
import { inMemoryPluginSecrets } from "./harness.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { pluginSecretsFeature } from "../../../../../apps/sypi/src/features/plugin-secrets/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const DATABASE: PluginSecretRow = {
  origin: "local:db",
  packageId: "database",
  packageName: "Database",
  secretId: "password",
  label: "Connection password",
  keyed: true,
  names: ["warehouse"],
};
const TOKEN: PluginSecretRow = {
  origin: "local:http",
  packageId: "http-client",
  packageName: "HTTP client",
  secretId: "token",
  label: "API token",
  keyed: false,
  names: [],
};

async function mount(
  source: PluginSecretsSource,
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(pluginSecretsFeature({ source }), ["settings.section.plugins"], {
    settings,
    columns: 100,
    rows: 40,
  });
  unmount = () => m.view.unmount();
  await m.settle();
  return m;
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
const typeInto = async (m: Mounted, placeholder: string, text: string) => {
  await m.view.user.press(m.view.getByRole("textbox", { name: placeholder }));
  await m.view.user.keyboard(text);
  await m.settle();
};

describe("package secrets", () => {
  it("lists each declared secret with the names that have a value, and never a value", async () => {
    const m = await mount(inMemoryPluginSecrets([DATABASE, TOKEN]));
    const frame = m.view.frame();
    expect(frame).toContain("Database · Connection password");
    expect(frame).toContain("warehouse");
    expect(frame).toContain("HTTP client · API token");
    expect(frame).toContain("not set");
  });

  it("saves a keyed secret under its name, drawing only the mask, and clears it by name", async () => {
    const m = await mount(inMemoryPluginSecrets([DATABASE]), { pluginSecrets: { maskGlyph: "*" } });
    await typeInto(m, "Name, such as a connection", "app");
    await typeInto(m, "Paste the secret", "hunter2!");
    expect(m.view.frame()).toContain("********");
    expect(m.view.frame()).not.toContain("hunter2!");
    await press(m, /Save secret/u);
    expect(m.view.frame()).toContain("Secret saved");
    expect(m.view.frame()).not.toContain("hunter2!");
    expect(m.view.frame()).toContain("app");
    await press(m, /Clear warehouse/u);
    expect(m.view.frame()).toContain("Secret cleared");
    expect(m.view.frame()).not.toContain("Clear warehouse");
  });

  it("asks for a name before saving a keyed secret", async () => {
    const m = await mount(inMemoryPluginSecrets([DATABASE]));
    await typeInto(m, "Paste the secret", "abcdef");
    await press(m, /Save secret/u);
    expect(m.view.frame()).toContain("Enter a name first");
  });

  it("an unkeyed secret shows stored once saved and offers Replace and Clear", async () => {
    const m = await mount(inMemoryPluginSecrets([TOKEN]));
    await typeInto(m, "Paste the secret", "abcdef");
    await press(m, /Save secret/u);
    expect(m.view.frame()).toContain("stored");
    expect(m.view.getByRole("button", { name: "Replace secret" })).toBeDefined();
    await press(m, /^Clear$/u);
    expect(m.view.frame()).toContain("not set");
  });

  it("shows the runtime's refusal and the labels from settings", async () => {
    const source = inMemoryPluginSecrets([TOKEN]);
    const m = await mount(source, { pluginSecrets: { title: "Passwords and tokens" } });
    expect(m.view.frame()).toContain("Passwords and tokens");
    await typeInto(m, "Paste the secret", "abc");
    await press(m, /Save secret/u);
    expect(m.view.frame()).toContain("4 to 1024 printable ASCII characters");
    m.config.set(configWith({ pluginSecrets: { title: "Secrets" } }));
    await m.settle();
    expect(m.view.frame()).toContain("Secrets");
    expect(m.view.frame()).not.toContain("Passwords and tokens");
  });

  it("saves what was pasted without its surrounding whitespace and refuses what cannot be stored", async () => {
    const sent: string[] = [];
    const source = inMemoryPluginSecrets([TOKEN]);
    const m = await mount({
      ...source,
      set: (target, name, value) => {
        sent.push(value);
        return source.set(target, name, value);
      },
    });
    await typeInto(m, "Paste the secret", "xoxb-1234-abcdef \t");
    await press(m, /Save secret/u);
    expect(sent).toEqual(["xoxb-1234-abcdef"]);
    expect(m.view.frame()).toContain("Secret saved");
    await typeInto(m, "Paste the secret", "pässword-1234");
    await press(m, /Replace secret/u);
    expect(sent).toHaveLength(1);
    expect(m.view.frame()).toContain("4 to 1024 printable ASCII characters");
  });

  it("says so when no installed package declares a secret", async () => {
    const m = await mount(inMemoryPluginSecrets([]));
    expect(m.view.frame()).toContain("No package asks for a secret");
  });

  it("answers a pressed Refresh with a short notice, from the empty card and from the list", async () => {
    const empty = await mount(inMemoryPluginSecrets([]));
    expect(empty.view.frame()).not.toContain("Up to date");
    await press(empty, /^Refresh$/u);
    expect(empty.view.frame()).toContain("Up to date");
    await unmount?.();
    const listed = await mount(inMemoryPluginSecrets([TOKEN]));
    expect(listed.view.frame()).not.toContain("Up to date");
    await press(listed, /^Refresh$/u);
    expect(listed.view.frame()).toContain("Up to date");
  });
});
