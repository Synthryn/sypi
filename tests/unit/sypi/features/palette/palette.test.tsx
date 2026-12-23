import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import {
  PALETTE_OPEN,
  createPaletteFeature,
  paletteFeature,
  type PaletteDeps,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(settings: Record<string, Record<string, unknown>> = {}, deps?: PaletteDeps) {
  const m = await mountFeature(
    deps === undefined ? paletteFeature : createPaletteFeature(deps),
    ["palette", "toasts"],
    { settings },
  );
  unmount = () => m.view.unmount();
  const ran: string[] = [];
  m.actions.register({
    id: "model.pick",
    title: "Choose model",
    slash: ["model"],
    run: () => void ran.push("model"),
  });
  m.actions.register({
    id: "settings.open",
    title: "Settings",
    run: (key) => void ran.push(`settings:${key ?? ""}`),
  });
  return { ...m, ran };
}

const visible = (m: { view: { frame: () => string } }): string[] =>
  [...m.view.frame().matchAll(/Item number (\d\d)/gu)].map(([, n]) => `item${String(Number(n))}`);

describe("command palette lists", () => {
  async function many() {
    const m = await mount({ palette: { maxResults: 50 } });
    for (let at = 0; at < 40; at += 1) {
      m.actions.register({
        id: `test.item${String(at)}`,
        title: `Item number ${String(at).padStart(2, "0")}`,
        run: () => void m.ran.push(`item${String(at)}`),
      });
    }
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    return m;
  }

  it("scrolls the row the arrows reached into view, and Enter runs it", async () => {
    const m = await many();
    const before = visible(m);
    for (let press = 0; press < 30; press += 1) await m.view.user.keyboard("{ArrowDown}");
    await m.settle();
    const shown = visible(m);
    expect(shown).not.toEqual(before);
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toHaveLength(1);
    expect(shown).toContain(m.ran[0]);
  });

  it("moves the highlight to the row the pointer is over, so Enter runs that one", async () => {
    const m = await many();
    for (let press = 0; press < 20; press += 1) await m.view.user.keyboard("{ArrowDown}");
    await m.settle();
    // The keys left the highlight on the last row; the row at the top is another one.
    const [top] = visible(m);
    await m.view.user.hover(
      m.view.getByRole("option", {
        name: `Item number ${String(Number(top?.slice(4))).padStart(2, "0")}`,
      }),
    );
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual([top]);
  });
});

describe("command palette", () => {
  it("says in a toast what a chosen command answered, and why it refused", async () => {
    const m = await mount({ progress: { reduceMotion: true } });
    toastsFeature.install(m);
    m.actions.register({
      id: "mode.on",
      title: "Mode on",
      run: () => ({ ok: true, message: "Mode switched on" }),
    });
    m.actions.register({
      id: "mode.refused",
      title: "Mode refused",
      run: () => ({ ok: false, reason: "Mode needs a plugin" }),
    });
    for (const [query, shown] of [
      ["Mode on", "Mode switched on"],
      ["Mode refused", "Mode needs a plugin"],
    ] as const) {
      await m.actions.run(PALETTE_OPEN);
      await m.settle();
      await m.view.user.keyboard(query);
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      await eventually(async () => {
        await m.settle();
        expect(m.view.frame()).toContain(shown);
      });
    }
  });

  it("opens from its action, filters commands and runs the chosen one", async () => {
    const m = await mount();
    expect(m.view.frame()).not.toContain("Choose model");
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Choose model");
    await m.view.user.keyboard("chm");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["model"]);
    expect(m.view.frame()).not.toContain("Choose model");
  });

  it("lists a command by its title with its description as the line under it", async () => {
    const m = await mount({ palette: { top: 0 } });
    m.actions.register({
      id: "plugin.command.pkg.memory-list",
      title: "Memory list",
      subtitle: "Show what the assistant remembers",
      slash: ["memory-list"],
      owner: "plugin:commands",
      run: () => undefined,
    });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const lines = m.view.frame().split("\n");
    const at = lines.findIndex((line) => line.includes("Memory list"));
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toContain("Show what the assistant");
  });

  it("is as wide as palette.width says, centred", async () => {
    const closeAt = async (width: number) => {
      const m = await mount({ palette: { width } });
      await m.actions.run(PALETTE_OPEN);
      await m.settle();
      const row =
        m.view
          .frame()
          .split("\n")
          .find((line) => line.includes("Command palette")) ?? "";
      await unmount?.();
      return row.indexOf("Command palette");
    };
    // Sheets snap to the standard widths (responsive.modalMd 72, modalLg 90).
    const narrow = await closeAt(72);
    const wide = await closeAt(90);
    // Centred: the left edge, and the title with it, moves half of the 18 columns the width grew by.
    expect(narrow - wide).toBe(9);
  });

  it("lists settings and opens the chosen one in Settings", async () => {
    const m = await mount();
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    await m.view.user.keyboard("results the palette lists");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["settings:palette.maxResults"]);
  });

  it("takes its placeholder from settings and can hide the settings group", async () => {
    const m = await mount({ palette: { placeholder: "Do something", settings: false } });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Do something");
    await m.view.user.keyboard("results the palette lists");
    await m.settle();
    expect(m.view.frame()).not.toContain("Command palette / Most results");
    expect(m.view.frame()).not.toContain("Interface / Command palette");
  });
});

let seq = 0;
const said = (id: string, role: "user" | "assistant", text: string): UiEvent[] => [
  { type: "message.started", sessionId: "s1", seq: ++seq, messageId: id, role },
  { type: "block.delta", sessionId: "s1", seq: ++seq, messageId: id, blockId: `${id}:t`, text },
];

async function ask(m: Awaited<ReturnType<typeof mount>>, text: string): Promise<string> {
  await m.actions.run(PALETTE_OPEN);
  await m.settle();
  await m.view.user.keyboard(text);
  await m.settle();
  return m.view.frame();
}

describe("scoped search", () => {
  it("@sessions lists sessions only and opening one continues it", async () => {
    const m = await mount();
    m.emit({ type: "session.opened", sessionId: "s1", seq: ++seq, title: "Parser rewrite" });
    m.actions.register({
      id: "session.resume",
      title: "x",
      palette: false,
      run: (id) => void m.ran.push(`resume:${id}`),
    });
    const frame = await ask(m, "@sessions ");
    expect(frame).toContain("Parser rewrite");
    expect(frame).not.toContain("Choose model");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["resume:s1"]);
  });

  it("@profiles lists the profiles and choosing one switches to it", async () => {
    const m = await mount({}, { profiles: () => ["work", "play"] });
    m.actions.register({
      id: "profile.pick",
      title: "Choose profile",
      run: (name) => void m.ran.push(`profile:${name}`),
    });
    const frame = await ask(m, "@profiles pla");
    expect(frame).toContain("play");
    expect(frame).not.toContain("work");
    expect(frame).not.toContain("Choose model");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["profile:play"]);
  });

  it("never reads profiles when the setting turns that scope off", async () => {
    let reads = 0;
    const profiles = () => {
      reads++;
      return ["work"];
    };
    const off = await mount({ palette: { profiles: false } }, { profiles });
    await ask(off, "@profiles ");
    expect(reads).toBe(0);
    expect(off.view.frame()).not.toContain("work");
  });

  it("@messages finds the assistant's captured messages and shows the original", async () => {
    const m = await mount();
    m.client.switchSession("s1");
    m.emit(
      ...said("u1", "user", "needle in my own question"),
      ...said("a1", "assistant", "an answer with the needle inside it"),
      ...said("a2", "assistant", "another reply about something else"),
    );
    m.actions.register({
      id: "transcript.reveal",
      title: "Show message",
      palette: false,
      run: (id) => void m.ran.push(`reveal:${id}`),
    });
    const frame = await ask(m, "@messages needle");
    expect(frame).toContain("an answer with the needle");
    expect(frame).not.toContain("my own question");
    expect(frame).not.toContain("another reply");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["reveal:a1"]);
  });

  it("an unscoped query leaves the assistant's messages alone", async () => {
    const m = await mount();
    m.client.switchSession("s1");
    m.emit(...said("a1", "assistant", "zebra crossing notes"));
    expect(await ask(m, "zebra")).not.toContain("zebra crossing");
  });

  it("follows the scope word, the message toggle and the excerpt length settings", async () => {
    const m = await mount({ palette: { scopeMessages: "@say", messageExcerpt: 12 } });
    m.client.switchSession("s1");
    m.emit(...said("a1", "assistant", "the quick brown fox jumps over the lazy dog"));
    const frame = await ask(m, "@say fox");
    expect(frame).toContain("fox jumps");
    expect(frame).not.toContain("lazy dog");
    expect(frame).toContain("@say");
  });

  it("shows each command as a plain row, with no icon glyph", async () => {
    const m = await mount();
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const row =
      m.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Choose model")) ?? "";
    expect(row).not.toContain("\u25ce");
    expect(row).not.toContain("\u2318");
  });
});

describe("palette icon column", () => {
  it("starts every row's title in the same column whatever its icon", async () => {
    const m = await mountFeature(paletteFeature, ["palette"], { rows: 60 });
    unmount = () => m.view.unmount();
    m.actions.register({ id: "status.open", title: "Zstatus", run: () => {} });
    m.actions.register({ id: "session.compact", title: "Zcompact", run: () => {} });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const at = (title: string): number =>
      m.view
        .frame()
        .split("\n")
        .map((line) => line.indexOf(title))
        .find((i) => i >= 0) ?? -1;
    expect(at("Zstatus")).toBeGreaterThan(0);
    expect(at("Zstatus")).toBe(at("Zcompact"));
  });
});

describe("palette key chords on a phone-width window", () => {
  it("shows a command's chord beside its title as on a wide window", async () => {
    const m = await mountFeature(paletteFeature, ["palette"], { columns: 45, rows: 60 });
    unmount = () => m.view.unmount();
    m.actions.register({ id: "test.chorded", title: "Zchorded", keys: ["f1"], run: () => {} });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const row =
      m.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Zchorded")) ?? "";
    expect(row).toContain("F1");
  });
});
