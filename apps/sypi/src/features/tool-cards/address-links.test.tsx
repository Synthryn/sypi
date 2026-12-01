import { afterEach, describe, expect, it } from "vitest";
import { ADDRESS_VIEW } from "../addresses/model.ts";
import { addressKindsFeature } from "../addresses/kinds.ts";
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
});
