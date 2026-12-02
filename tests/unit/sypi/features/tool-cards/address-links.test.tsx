import { afterEach, describe, expect, it } from "vitest";
import { ADDRESS_VIEW } from "../../../../../apps/sypi/src/features/addresses/model.ts";
import {
  addressKindsFeature,
  currentAddressKinds as kindsSnapshot,
} from "../../../../../apps/sypi/src/features/addresses/kinds.ts";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const viewer =
  (opened: string[]) =>
  ({
    actions,
  }: {
    readonly actions: {
      provide(action: { id: string; title: string; run: (argument?: string) => void }): unknown;
    };
  }) => {
    actions.provide({ id: ADDRESS_VIEW, title: "View", run: (a) => void opened.push(a ?? "") });
  };

const search = (output: unknown, input: object = {}) => ({
  id: "s1",
  name: "search",
  input: JSON.stringify(input),
  output: JSON.stringify(output),
  ok: true,
});

describe("search card address links", () => {
  it("links the address searched and each address that matched, and opens it", async () => {
    const opened: string[] = [];
    const m = await mount(
      [
        search(
          {
            matches: [
              { path: "@docs/start", line: 3 },
              { path: "src/a.ts", line: 9 },
            ],
          },
          { path: "@docs" },
        ),
      ],
      { tools: { collapsedSearch: false } },
      false,
      undefined,
      undefined,
      viewer(opened),
    );
    expect(m.view.getByRole("link", { name: "Open @docs" })).toBeDefined();
    await m.view.user.press(m.view.getByRole("link", { name: "Open @docs/start" }));
    expect(opened).toEqual(["@docs/start"]);
  });

  it("offers no link for plain file paths", async () => {
    const m = await mount(
      [search({ matches: [{ path: "src/a.ts", line: 9 }] }, { path: "src" })],
      { tools: { collapsedSearch: false } },
      false,
      undefined,
      undefined,
      viewer([]),
    );
    expect(m.view.queryByRole("link")).toBeNull();
  });

  it("counts only known kinds against the link cap", async () => {
    const unknown = Array.from({ length: 8 }, (_, i) => ({ path: `@nope${i}/x`, line: 1 }));
    const m = await mount(
      [search({ matches: [...unknown, { path: "@docs/start", line: 2 }] })],
      { tools: { collapsedSearch: false } },
      false,
      undefined,
      undefined,
      viewer([]),
    );
    expect(m.view.getByRole("link", { name: "Open @docs/start" })).toBeDefined();
  });
});

describe("package address kinds", () => {
  it("links a package kind once the runtime reports it enabled, not before", async () => {
    let asked = 0;
    const m = await mount(
      [search({ matches: [{ path: "@notion/page", line: 1 }] })],
      { tools: { collapsedSearch: false } },
      false,
      undefined,
      undefined,
      viewer([]),
    );
    expect(m.view.queryByRole("link")).toBeNull();
    const stop = addressKindsFeature({
      control: {
        addressKinds: async () => {
          asked += 1;
          return ["docs", "notion"];
        },
      },
    }).install({
      slots: m.slots,
      client: m.client,
      app: m.app,
      config: m.config,
      actions: m.actions,
    });
    await m.settle();
    await m.settle();
    expect(m.view.getByRole("link", { name: "Open @notion/page" })).toBeDefined();
    await m.settle();
    expect(asked).toBe(1);
    stop();
  });

  it("follows the runtime's kinds after a package change and keeps an unchanged list", async () => {
    let reply = ["docs"];
    const listeners = new Set<() => void>();
    const m = await mount([], {}, false, undefined, undefined, viewer([]));
    const extensions = {
      onChanged: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const stop = addressKindsFeature({
      control: { addressKinds: async () => reply },
      extensions: extensions as never,
    }).install({
      slots: m.slots,
      client: m.client,
      app: m.app,
      config: m.config,
      actions: m.actions,
    });
    await m.settle();
    const first = kindsSnapshot();
    expect(first).toEqual(["docs"]);
    listeners.forEach((l) => l());
    await m.settle();
    expect(kindsSnapshot()).toBe(first);
    reply = ["docs", "github"];
    listeners.forEach((l) => l());
    await m.settle();
    expect(kindsSnapshot()).toEqual(["docs", "github"]);
    stop();
  });
});
