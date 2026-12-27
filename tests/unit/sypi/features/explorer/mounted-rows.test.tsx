import { useEffect, type ComponentProps, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { explorerFeature } from "../../../../../apps/sypi/src/features/explorer/index.tsx";
import { EXPLORER_OPEN } from "../../../../../apps/sypi/src/features/explorer/model.ts";
import type * as List from "../../../../../apps/sypi/src/ui/list.tsx";
import { eventually } from "../../../../helpers/eventually.ts";
import { mountFeature } from "../testing.tsx";
import { cleanup, project } from "./fixture.ts";

const mounted = vi.hoisted(() => ({ now: 0, peak: 0 }));
// Rows out of view are in no frame, so mounts are counted: each one costs memory whether it shows or not.
vi.mock("../../../../../apps/sypi/src/ui/list.tsx", async (original) => {
  const list = await original<typeof List>();
  const Drawn = list.ListRow;
  function ListRow(props: ComponentProps<typeof Drawn>): ReactElement {
    useEffect(() => {
      mounted.now++;
      mounted.peak = Math.max(mounted.peak, mounted.now);
      return () => {
        mounted.now--;
      };
    }, []);
    return <Drawn {...props} />;
  }
  return { ...list, ListRow };
});

afterEach(cleanup);

const files = (count: number, name: (at: string) => string): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, at) => [name(String(at).padStart(3, "0")), ""]),
  );

async function openTree(tree: Record<string, string>, rows = 40) {
  const m = await mountFeature(explorerFeature, ["sidebar.left", "palette"], {
    settings: { progress: { reduceMotion: true } },
    columns: 100,
    rows,
  });
  const shows = (text: string) =>
    eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain(text);
    });
  mounted.now = 0;
  mounted.peak = 0;
  m.app.set((state) => ({
    ...state,
    runtime: { profile: "Default", workspace: project(tree) },
  }));
  await m.actions.run(EXPLORER_OPEN);
  return { ...m, shows };
}

const SHORT_THEN_LONG = {
  ...files(300, (at) => `deep/asset-${at}.txt`),
  ...files(12, (at) => `top-${at}.md`),
};

it("never mounts every hit of a broad filter typed over a short tree", async () => {
  const m = await openTree(SHORT_THEN_LONG);
  try {
    await m.shows("top-011.md");
    await m.view.user.keyboard("asset");
    await m.shows("asset-000.txt");
    expect(mounted.peak).toBeGreaterThan(5);
    expect(mounted.peak).toBeLessThan(100);
  } finally {
    await m.view.unmount();
  }
});

it("never mounts every file of a big folder opened in a short tree", async () => {
  const m = await openTree(SHORT_THEN_LONG);
  try {
    await m.shows("top-011.md");
    await m.view.user.keyboard("{Enter}");
    await m.shows("asset-000.txt");
    expect(m.view.frame()).toContain("deep");
    expect(mounted.peak).toBeLessThan(100);
    await m.view.user.keyboard("{End}");
    await m.shows("top-011.md");
  } finally {
    await m.view.unmount();
  }
});

it.each([30, 38, 40, 60])("wheels past the first rows in a window %i rows high", async (rows) => {
  const m = await openTree(
    files(90, (at) => `asset-${at}.txt`),
    rows,
  );
  try {
    await m.shows("asset-000.txt");
    await eventually(async () => {
      await m.view.user.scroll(
        m.view.getByText(/asset-\d+\.txt/u.exec(m.view.frame())?.[0] ?? ""),
        6,
      );
      await m.settle();
      expect(m.view.frame()).not.toContain("asset-000.txt");
    });
  } finally {
    await m.view.unmount();
  }
});

it("lets the wheel leave the cursor's row and come near it again without being pulled to it", async () => {
  const m = await openTree(files(90, (at) => `asset-${at}.txt`));
  const wheel = async (to: string, by: number) => {
    for (let turn = 0; turn < 60 && !m.view.frame().includes(to); turn++) {
      const shown = m.view.frame().match(/asset-\d+\.txt/gu) ?? [];
      await m.view.user.scroll(m.view.getByText(shown[Math.floor(shown.length / 2)] ?? ""), by);
      await m.settle();
    }
    expect(m.view.frame()).toContain(to);
  };
  try {
    await m.shows("asset-000.txt");
    await wheel("asset-089.txt", 12);
    expect(mounted.now).toBeLessThan(60);
    await wheel("asset-030.txt", -8);
    await wheel("asset-004.txt", -3);
    expect(m.view.frame()).not.toContain("asset-000.txt");
  } finally {
    await m.view.unmount();
  }
});
