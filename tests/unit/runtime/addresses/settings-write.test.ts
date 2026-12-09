import { describe, expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { SettingCatalogEntry } from "../../../../packages/protocol/src/setting-protection.ts";
import {
  settingsKind,
  type SettingChangeOffer,
} from "../../../../packages/runtime/src/addresses/kinds-settings.ts";
import {
  catalogSettings,
  catalogValues,
  withValues,
} from "../../../../packages/runtime/src/addresses/setting-catalog.ts";
import { AddressRuntime } from "../../../../packages/runtime/src/addresses/runtime.ts";
import type { AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";

const entry = (over: Partial<SettingCatalogEntry> & { id: string }): SettingCatalogEntry => ({
  type: "integer",
  description: `About ${over.id}.`,
  sensitive: false,
  value: "1",
  min: 0,
  max: 9,
  live: true,
  global: true,
  ...over,
});

/** The entry as the client sends it: a field at its usual value is left out. */
function toWire(row: SettingCatalogEntry): ControlObject {
  const { sensitive, live, global, ...rest } = row;
  return {
    ...rest,
    ...(sensitive ? { sensitive: true } : {}),
    ...(live ? {} : { live: false }),
    ...(global ? {} : { global: false }),
  };
}

const catalog: SettingCatalogEntry[] = [
  entry({ id: "ask.timeoutSeconds" }),
  entry({
    id: "ui.density",
    type: "enum",
    options: ["roomy", "tight"],
    value: "roomy",
    default: "roomy",
    source: "default",
  }),
  entry({ id: "ui.pinned", value: "2", default: "1", source: "project" }),
  entry({ id: "ui.theme", restart: true, type: "string", value: "dark" }),
  {
    id: "files.mode",
    type: "string",
    description: "Which files the agent may touch.",
    sensitive: true,
    live: true,
    global: true,
  },
  entry({ id: "project.only", live: false, global: false }),
  entry({ id: "panes.layout", type: "object", value: '{"a":1}' }),
];

const run = (over: Partial<AddressRun> = {}): AddressRun => ({
  sessionKey: "key",
  sessionId: "s1",
  runId: "run-1",
  profileId: "p",
  scope: {} as AddressRun["scope"],
  profile: {} as AddressRun["profile"],
  configRevision: "rev",
  writes: false,
  settingsWrites: true,
  workspaceRoot: "/tmp",
  workspaceReadable: false,
  settings: [
    ...(catalogSettings({ revision: "r1", entries: catalog.map(toWire) })?.rows ?? []),
    { key: "context.rule", value: "x", source: "profile p" },
  ],
  skills: [],
  rules: async () => undefined,
  outputs: { list: async () => [], read: async () => undefined },
  attended: true,
  ...over,
});

function harness() {
  const asked: { key: string; value: string; offer: SettingChangeOffer }[] = [];
  let answer: "session" | "saved" | "declined" | "unanswered" = "session";
  const router = new AddressRuntime([
    settingsKind({
      maxValueChars: () => 64,
      request: async (_run, change, offer) => {
        asked.push({ ...change, offer });
        return answer === "declined" ? { outcome: "declined", reason: "no" } : { outcome: answer };
      },
    }),
  ]);
  return { asked, router, answer: (next: typeof answer) => (answer = next) };
}

describe("the settings catalog the agent reads", () => {
  it("lists every entry and describes one with its type, meaning and how it may change", async () => {
    const { router } = harness();
    expect(await router.read(run(), "@settings")).toContain("ui.density");
    const text = await router.read(run(), "@settings/ui.density");
    expect(text).toContain("type: one of roomy, tight");
    expect(text).toContain("default: roomy");
    expect(text).toContain("source: the built-in default");
    expect(text).toContain("about: About ui.density.");
    expect(text).toContain("write the new value to @settings/ui.density");
  });

  it("never shows a refused setting's value and says the agent cannot change it", async () => {
    const { router } = harness();
    const text = await router.read(run(), "@settings/files.mode");
    expect(text).toContain("files.mode = (hidden)");
    expect(text).toContain("change: not by you");
  });

  it("leaves a malformed or oversize entry out and keeps the rest", () => {
    expect(catalogSettings({})).toBeUndefined();
    expect(catalogSettings([])).toBeUndefined();
    const kept = entry({ id: "keep.me" });
    const listed = catalogSettings({
      revision: "r",
      entries: [
        { id: "a.b" },
        toWire(entry({ id: "a.c", type: "list" as never })),
        toWire(entry({ id: "a.d", value: "x".repeat(8193) })),
        toWire(entry({ id: "a.e", type: "enum", options: Array(257).fill("o") })),
        toWire(kept),
      ],
    });
    expect(listed?.rows.map((row) => row.key)).toEqual(["keep.me"]);
  });

  it("says a value was too long to show, rather than hidden", () => {
    const { value: _value, ...omitted } = entry({
      id: "a.b",
      valueOmitted: true,
    });
    const [row] = catalogSettings({ revision: "r", entries: [toWire(omitted)] })?.rows ?? [];
    expect(row?.value).toBe("(too long to show)");
  });

  it("shows the current value after a delta, and never reveals a refused one", () => {
    const held = catalogSettings({
      revision: "r",
      entries: catalog.map(toWire),
    });
    const rows = withValues(held?.rows ?? [], {
      "ask.timeoutSeconds": "7",
      "ui.density": null,
      "files.mode": "secret",
      "not.listed": "1",
    });
    const text = (key: string) => rows.find((row) => row.key === key)?.value;
    expect(text("ask.timeoutSeconds")).toBe("7");
    expect(text("ui.density")).toBe("(too long to show)");
    expect(text("files.mode")).toBe("(hidden)");
    expect(text("ui.theme")).toBe("dark");
    expect(rows.find((row) => row.key === "ask.timeoutSeconds")?.catalog?.max).toBe(9);
  });

  it("reads a value delta only when it is well formed", () => {
    expect(catalogValues({ revision: "r", values: { a: "1", b: null } })?.values).toEqual({
      a: "1",
      b: null,
    });
    expect(catalogValues({ revision: "", values: {} })).toBeUndefined();
    expect(catalogValues({ revision: "r", values: { a: 1 } })).toBeUndefined();
    expect(catalogValues({ revision: "r", values: { a: "x".repeat(8193) } })).toBeUndefined();
  });
});

describe("a change the agent proposes", () => {
  it("is refused for a sensitive setting without a card, whatever its name", async () => {
    const { router, asked } = harness();
    await expect(router.write(run(), "@settings/files.mode", "x", "create")).rejects.toThrow(
      /only the user can change it/u,
    );
    expect(asked).toEqual([]);
  });

  it("is refused for a profile value, an unknown key and a setting only files can set", async () => {
    const { router, asked } = harness();
    await expect(router.write(run(), "@settings/context.rule", "y", "create")).rejects.toThrow(
      /a profile value/u,
    );
    await expect(router.write(run(), "@settings/nope.key", "y", "create")).rejects.toThrow(
      /no such setting/u,
    );
    await expect(router.write(run(), "@settings/project.only", "1", "create")).rejects.toThrow(
      /project or profile files/u,
    );
    expect(asked).toEqual([]);
  });

  it("offers only save for a setting that waits for a restart, and a plain write points to /save", async () => {
    const { router, asked, answer } = harness();
    await expect(router.write(run(), "@settings/ui.theme", "light", "create")).rejects.toThrow(
      /ui\.theme\/save/u,
    );
    expect(asked).toEqual([]);
    answer("saved");
    expect(await router.write(run(), "@settings/ui.theme/save", "light", "create")).toContain(
      "applies after SyPi restarts",
    );
    expect(asked[0]?.offer).toEqual({ session: false, save: true });
  });

  it("is session-only unless the address ends in /save, which asks to keep it", async () => {
    const { router, asked, answer } = harness();
    expect(await router.write(run(), "@settings/ui.density", "tight", "create")).toContain(
      "until SyPi restarts",
    );
    answer("saved");
    expect(await router.write(run(), "@settings/ui.density/save", "tight", "create")).toContain(
      "saved to the user's settings",
    );
    expect(asked.map((row) => row.offer)).toEqual([
      { session: true, save: false },
      { session: false, save: true },
    ]);
    await expect(router.write(run(), "@settings/project.only/save", "1", "create")).rejects.toThrow(
      /project or profile files/u,
    );
  });

  it("reads namespaces as a tree with . or / between parts", async () => {
    const { router } = harness();
    const dotted = await router.read(run(), "@settings/ui");
    expect(dotted).toContain("ui.density");
    expect(dotted).toContain("ui.theme");
    expect(dotted).not.toContain("ask.timeoutSeconds");
    expect(await router.read(run(), "@settings/ui/density")).toBe(
      await router.read(run(), "@settings/ui.density"),
    );
  });

  it("takes a structured value as one line and honours the user's length limit", async () => {
    const { router, asked } = harness();
    await router.write(run(), "@settings/panes.layout", '{"b":2}', "create");
    expect(asked).toEqual([
      {
        key: "panes.layout",
        value: '{"b":2}',
        offer: { session: true, save: false },
      },
    ]);
    await expect(
      router.write(run(), "@settings/panes.layout", `{"b":"${"x".repeat(64)}"}`, "create"),
    ).rejects.toThrow(/at most 64 characters/u);
  });

  it("leaves the setting alone when the person declines", async () => {
    const { router, answer } = harness();
    answer("declined");
    await expect(
      router.write(run(), "@settings/ask.timeoutSeconds", "5", "create"),
    ).rejects.toThrow(/declined the change/u);
  });
});

describe("a change that cannot or does not happen", () => {
  it("tells the model not to retry when nobody answers in time", async () => {
    const { router, answer } = harness();
    answer("unanswered");
    await expect(
      router.write(run(), "@settings/ask.timeoutSeconds", "5", "create"),
    ).rejects.toThrow(/did not answer in time and nothing changed; do not propose it again/u);
  });

  it("refuses to save a value a project file pins, without asking, but still offers a session change", async () => {
    const { router, asked } = harness();
    await expect(router.write(run(), "@settings/ui.pinned/save", "3", "create")).rejects.toThrow(
      /pinned by the project's settings.*only the user can change it/u,
    );
    expect(asked).toEqual([]);
    await router.write(run(), "@settings/ui.pinned", "3", "create");
    expect(asked).toHaveLength(1);
  });
});

describe("the settings-changes gate", () => {
  it("opens settings proposals without opening any other address write", async () => {
    const { router, asked } = harness();
    await router.write(
      run({ writes: false, settingsWrites: true }),
      "@settings/ask.timeoutSeconds",
      "5",
      "create",
    );
    expect(asked).toHaveLength(1);
    expect(router.describe(run()).find((row) => row.kind === "settings")?.writable).toBe(true);
  });

  it("is closed when the user turned it off, even with model writes allowed", async () => {
    const { router, asked } = harness();
    await expect(
      router.write(
        run({ writes: true, settingsWrites: false }),
        "@settings/ask.timeoutSeconds",
        "5",
        "create",
      ),
    ).rejects.toThrow(/settings changes are off/u);
    expect(
      router
        .describe(run({ writes: true, settingsWrites: false }))
        .find((row) => row.kind === "settings")?.writable,
    ).toBe(false);
    expect(asked).toEqual([]);
  });
});
