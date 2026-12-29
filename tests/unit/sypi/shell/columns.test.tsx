import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginManifestClientSurfaces } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { createPages } from "../../../../apps/sypi/src/client-extensions/pages.ts";
import type { Feature } from "../../../../apps/sypi/src/features/feature.ts";
import {
  setCheckpointLoader,
  setRecentLoader,
} from "../../../../apps/sypi/src/shell/shell-client.ts";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { eventually } from "../../../helpers/eventually.ts";
import { installLiveClock, waiting } from "./live-client.tsx";
import { columnOf, mountShell } from "./testing.tsx";

let mounted: { readonly stop: () => Promise<void> } | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
  vi.unstubAllEnvs();
});

const SIZES = [
  [60, 20],
  [100, 30],
  [120, 36],
] as const;

const session = (id: string, title: string, updatedAt: number) => ({
  id,
  title,
  updatedAt,
  pinned: false,
  archived: false,
  profileId: null,
  sequence: "1",
  revision: "1",
});

async function sidebar(columns: number, rows: number, noColor = false) {
  if (noColor) vi.stubEnv("NO_COLOR", "1");
  const size = { columns, rows, ...(noColor ? { styleEnvironment: { noColor } } : {}) };
  const t = await mountShell([sidebarsFeature], {}, size);
  mounted = t;
  setRecentLoader(t.app, () =>
    Promise.resolve([session("a", "Auth fix", Date.now()), session("b", "Old thing", 1)]),
  );
  setCheckpointLoader(t.app, () =>
    Promise.resolve([{ session: "b", turn: 1, title: "fix it", files: 2 }]),
  );
  // Narrower than the docked sidebar needs: the same sidebar opens as a drawer.
  if (columns < 110) await t.actions.run("sidebar.left.toggle");
  await eventually(async () => {
    await t.settle();
    expect(t.view.frame()).toContain("Old thing");
  });
  return t.view.frame();
}

describe("the sidebar's two columns", () => {
  it.each(SIZES)("starts its words in one column at %ix%i", async (columns, rows) => {
    const frame = await sidebar(columns, rows);
    const words = ["Sessions", "Auth fix", "Old thing", "/work"];
    // A short drawer leaves the panels out.
    if (rows >= 24) words.push("Panels", "Checkpoints", "Turn 1", "Notifications");
    expect(words.map((word) => [word, columnOf(frame, word)])).toEqual(
      words.map((word) => [word, 4]),
    );
    const marks = ["\u25cf", "\u2304"].filter((mark) => frame.includes(mark));
    expect(marks.map((mark) => columnOf(frame, mark))).toEqual(marks.map(() => 1));
  });

  it.each(SIZES)("marks the selected row without moving its title at %ix%i", async (c, r) => {
    const frame = await sidebar(c, r, true);
    const title = columnOf(frame, "Old thing");
    expect(columnOf(frame, "Auth fix")).toBe(title);
    expect(columnOf(frame, "\u203a")).toBe(title - 3);
    expect(columnOf(frame, "Sessions")).toBe(title);
    expect(columnOf(frame, "/work")).toBe(title);
    const words = r >= 24 ? ["Panels", "Turn 1"] : [];
    expect(words.map((word) => [word, columnOf(frame, word)])).toEqual(
      words.map((word) => [word, title]),
    );
  });
});

describe("the conversation's column", () => {
  installLiveClock();

  it.each(SIZES)("holds the reply and the status line at %ix%i", async (columns, rows) => {
    const t = await waiting({ columns, rows });
    const lines = t.view.frame().split("\n");
    const status = lines.find((line) => line.includes("needs approval")) ?? "";
    const card = lines.find((line) => line.includes("Permission needed")) ?? "";
    // The card's border, the reply's words and the status dot share one edge.
    const edge = card.lastIndexOf("\u2502", card.indexOf("\u2590"));
    expect(status.indexOf("\u25cf")).toBe(edge);
    const reply = columnOf(t.view.frame(), "I will read");
    // At 60x20 the approval card leaves no room for the reply.
    expect(reply < 0 ? edge : reply).toBe(edge);
    // A docked sidebar's channel rows: dot in the mark column, name in the text column.
    const channel = lines.find((line) => line.includes("Desktop"));
    expect(
      channel === undefined ? [] : [channel.indexOf("\u25cf"), channel.indexOf("Desktop")],
    ).toEqual(columns >= 110 ? [1, 4] : []);
  });
});

it("titles a plugin's page with the title it declares, never its owner id", async () => {
  const declared = {
    pages: [{ id: "usage", title: "Token spend", slash: ["spend"] }],
  } as unknown as PluginManifestClientSurfaces;
  const pages: Feature = {
    id: "page-probe",
    install(context) {
      const made = createPages(context, "acme.tools", declared);
      made.pages.register("usage", { render: () => <span>PAGEBODY</span> });
      return made.dispose;
    },
  };
  const t = await mountShell([pages]);
  mounted = t;
  await t.actions.run("page.acme.tools.usage");
  await t.settle();
  const header = t.view.frame().split("\n").slice(0, 3).join("\n");
  expect(header).toContain("Token spend");
  expect(header).not.toMatch(/usage|acme/iu);
});
