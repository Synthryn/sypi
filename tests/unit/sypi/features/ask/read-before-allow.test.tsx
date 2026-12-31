import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteKey } from "../../../../../apps/sypi/src/actions/chord-hint.tsx";
import type { SettingChanges } from "../../../../../apps/sypi/src/features/ask/setting-change.ts";
import { modalsOpen } from "../../../../../apps/sypi/src/ui/modals-open.ts";
import { configWith } from "../testing.tsx";
import { mount } from "./harness.tsx";

/** The press guard as shipped: a test waits it out, so a card is never answered by luck. */
const GUARDED = { ask: { permissionGuardMillis: 1000 } };

const REST = /Show rest/u;

type Mounted = Awaited<ReturnType<typeof mount>>;

const words = (count: number): string[] =>
  Array.from({ length: count }, (_, at) => `word${String(at + 1).padStart(3, "0")}`);

const PLUGIN = { id: "sypi-goal", origin: "registry.example/goal" };
const option = (label: string) => ({ label, description: null });

const permission = (question: string) => ({
  mode: "single" as const,
  question,
  options: [option("Deny"), option("Allow once"), option("Allow for this session")],
  recommended: ["Deny"],
  origin: PLUGIN,
});

const setting = (value: string) => ({
  mode: "single" as const,
  question: "Change a setting?",
  options: [option("Decline"), option("Until SyPi restarts"), option("Save to my settings")],
  recommended: ["Decline"],
  change: { key: "edits.modelFormats", value },
});

const changes = (from = "{}"): SettingChanges => ({
  inspect: () => ({
    ok: true,
    from,
    source: "default",
    description: "How a model writes its edits.",
    allowed: "structured",
    restart: false,
    session: true,
    save: true,
  }),
  apply: () => ({ ok: true, undo: () => undefined }),
});

const SIZES = [
  { columns: 40, rows: 12 },
  { columns: 40, rows: 20 },
  { columns: 60, rows: 16 },
  { columns: 100, rows: 30 },
];

/** Walks the focus to the button `name` with Tab, as a person without a pointer does. */
async function tabTo(t: Mounted, name: RegExp): Promise<void> {
  const { column, row } = t.view.getByRole("button", { name });
  for (let tabs = 0; tabs < 12; tabs++) {
    const at = t.focused();
    if (
      at !== null &&
      column !== null &&
      row !== null &&
      column >= at.column &&
      column < at.column + at.width &&
      row >= at.row &&
      row < at.row + at.height
    )
      return;
    await t.keys("{Tab}");
  }
  throw new Error(`no focus on ${name}:\n${t.view.frame()}`);
}

/** Presses the button `name` until an answer went out; the words that were never on screen by then. */
async function unseenWhenAllowed(
  t: Mounted,
  name: RegExp,
  by: "click" | "Enter" | "Space",
  all: readonly string[],
): Promise<string[]> {
  const seen = new Set<string>();
  const look = (): void => {
    const frame = t.view.frame();
    for (const word of all) if (frame.includes(word)) seen.add(word);
  };
  for (let press = 0; press < 80; press++) {
    // Past the press guard, which starts again with whatever the last press showed.
    await vi.advanceTimersByTimeAsync(1000);
    await t.settle();
    look();
    // While words are below, the button says so instead of granting.
    const rest = t.view.queryByRole("button", { name: REST }) !== null;
    const next = rest ? REST : name;
    if (by === "click") await t.view.user.press(t.view.getByRole("button", { name: next }));
    else {
      await tabTo(t, next);
      await t.keys(by === "Enter" ? "{Enter}" : " ");
    }
    await t.settle();
    if (t.control.answers.length > 0) return all.filter((word) => !seen.has(word));
  }
  throw new Error(`never allowed:\n${t.view.frame()}`);
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

describe.each(SIZES)("at $columns x $rows a long request", (size) => {
  const all = words(120);

  it.each([
    ["a click", "click", /Allow once/u],
    ["Enter", "Enter", /Allow once/u],
    ["Space", "Space", /Allow for this session/u],
  ] as const)(
    "of a package is allowed by %s only once all of it was shown",
    async (_, by, name) => {
      const t = await mount(GUARDED, size);
      try {
        await t.ask("q1", permission(all.join(" ")));
        expect(await unseenWhenAllowed(t, name, by, all)).toEqual([]);
      } finally {
        await t.view.unmount();
      }
    },
  );

  it.each([
    ["a click", "click", /Save to my settings/u],
    ["Enter", "Enter", /Until SyPi/u],
  ] as const)(
    "to change a setting is taken by %s only once all of it was shown",
    async (_, by, name) => {
      const t = await mount(GUARDED, size, changes());
      try {
        await t.ask("q1", setting(all.join(" ")));
        expect(await unseenWhenAllowed(t, name, by, all)).toEqual([]);
      } finally {
        await t.view.unmount();
      }
    },
  );

  it("is refused unread", async () => {
    for (const [asked, name] of [
      [permission(all.join(" ")), /Deny/u],
      [setting(all.join(" ")), /Decline/u],
    ] as const) {
      const t = await mount(GUARDED, size, changes());
      try {
        await t.ask("q1", asked);
        await vi.advanceTimersByTimeAsync(1000);
        await t.settle();
        await t.view.user.press(t.view.getByRole("button", { name }));
        await t.settle();
        expect(t.control.answers).toHaveLength(1);
      } finally {
        await t.view.unmount();
      }
    }
  });
});

describe.each([
  { columns: 80, rows: 24 },
  { columns: 100, rows: 30 },
])("at $columns x $rows what fits its card", (size) => {
  it.each([
    ["request", permission("Allow this package to keep working?"), /Allow once/u],
    ["change", setting("{}"), /Save to my settings/u],
    [
      "question of a package",
      { ...permission("Allow it in every folder?"), callId: "dialog-1" },
      /Submit/u,
    ],
  ])("is answered by the first press: a %s", async (_, asked, name) => {
    const t = await mount(GUARDED, size, changes());
    try {
      await t.ask("q1", asked);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      expect(t.view.frame()).not.toMatch(/Show rest|More below/u);
      await t.view.user.press(t.view.getByRole("button", { name }));
      await t.settle();
      expect(t.control.answers).toHaveLength(1);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("the agent's own question", () => {
  it("grants nothing and takes one press, however long it is", async () => {
    const t = await mount(GUARDED, { columns: 40, rows: 12 });
    try {
      const { origin: _origin, ...own } = permission(words(110).join(" "));
      await t.ask("q1", own);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await t.view.user.press(t.view.getByRole("button", { name: /Submit/u }));
      await t.settle();
      expect(t.control.answers).toHaveLength(1);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a key held on Allow", () => {
  it("does not run through a long request", async () => {
    const t = await mount(GUARDED, { columns: 60, rows: 16 });
    try {
      await t.ask("q1", permission(words(120).join(" ")));
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await tabTo(t, REST);
      for (let held = 0; held < 60; held++) {
        noteKey({ key: "Enter", modifiers: [], eventType: "press" });
        await t.keys("{Enter}");
        await vi.advanceTimersByTimeAsync(30);
      }
      expect(t.view.frame()).not.toContain("word120");
      expect(t.control.answers).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a proposed change", () => {
  it("has to be shown again when today's value changes while the card is open", async () => {
    let from = "{}";
    const t = await mount(
      GUARDED,
      { columns: 60, rows: 16 },
      {
        ...changes(),
        inspect: () => ({
          ok: true,
          from,
          source: "default",
          description: "How a model writes its edits.",
          allowed: "structured",
          restart: false,
          session: true,
          save: true,
        }),
      },
    );
    try {
      await t.ask("q1", setting("{}"));
      const all = words(60);
      from = all.join(" ");
      t.config.set(configWith({ ask: { permissionGuardMillis: 1000, title: "Redrawn" } }));
      await t.settle();
      expect(await unseenWhenAllowed(t, /Save to my settings/u, "click", all)).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a window made narrower", () => {
  it("does not count what it now cuts off as shown", async () => {
    const t = await mount(GUARDED, { columns: 160, rows: 40 });
    try {
      const all = words(300);
      await t.ask("q1", permission(all.join(" ")));
      await t.view.user.resize(40, 14);
      await t.settle();
      expect(await unseenWhenAllowed(t, /Allow once/u, "click", all)).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a request under a sheet", () => {
  it("is not allowed while the sheet covers it", async () => {
    const t = await mount(GUARDED, { columns: 100, rows: 30 });
    try {
      modalsOpen.set(1);
      await t.ask("q1", permission("Allow this package to keep working?"));
      await vi.advanceTimersByTimeAsync(5000);
      await t.settle();
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      expect(t.control.answers).toEqual([]);
      modalsOpen.set(0);
      await t.settle();
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      await t.settle();
      expect(t.control.answers).toHaveLength(1);
    } finally {
      modalsOpen.set(0);
      await t.view.unmount();
    }
  });
});

describe.each([
  { mode: "full", columns: 40, rows: 12 },
  { mode: "full", columns: 40, rows: 24 },
  { mode: "full", columns: 60, rows: 16 },
  { mode: "full", columns: 100, rows: 40 },
  { mode: "minimal", columns: 40, rows: 24 },
  { mode: "minimal", columns: 100, rows: 30 },
])("a question that grants something, in $mode at $columns x $rows", ({ mode, columns, rows }) => {
  const all = words(110);
  const folder = {
    mode: "single" as const,
    question: all.join(" "),
    options: [option("Allow everywhere"), option("Not now")],
    recommended: ["Allow everywhere"],
    origin: PLUGIN,
    callId: "dialog-1",
  };

  it("is answered by its keys only once all of it was shown", async () => {
    for (const key of ["{Enter}", ...(mode === "minimal" ? ["{Alt>}1{/Alt}"] : [])]) {
      const t = await mount({ ...GUARDED, ui: { mode } }, { columns, rows });
      try {
        await t.ask("q1", folder);
        const seen = new Set<string>();
        for (let press = 0; press < 80 && t.control.answers.length === 0; press++) {
          await vi.advanceTimersByTimeAsync(1000);
          await t.settle();
          for (const word of all) if (t.view.frame().includes(word)) seen.add(word);
          await t.keys(key);
        }
        expect(t.control.answers).toHaveLength(1);
        expect(all.filter((word) => !seen.has(word))).toEqual([]);
      } finally {
        await t.view.unmount();
      }
    }
  });

  it("is skipped unread", async () => {
    const t = await mount({ ...GUARDED, ui: { mode } }, { columns, rows });
    try {
      await t.ask("q1", folder);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await t.keys("{Escape}");
      expect(t.control.answers).toEqual([["q1", null]]);
    } finally {
      await t.view.unmount();
    }
  });
});
