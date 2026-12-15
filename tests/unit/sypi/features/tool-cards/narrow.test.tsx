import { afterEach, describe, expect, it } from "vitest";
import { mount, rowWith, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

describe("a tool card on a phone", () => {
  it("keeps a long tool name, its time and its status on one row", async () => {
    const name = "reader-formats-archive-list-everything";
    const t = await mount(
      [{ id: "a", name, input: "{}", output: "ok", ok: true }],
      {},
      false,
      24,
      40,
    );
    const row = rowWith(t.view.frame(), "reader-formats");
    expect(row).toContain("…");
    expect(row).toContain("\u2713");
  });

  it("keeps the chevron, a package tool's title and its status on one row in a narrow bubble", async () => {
    const t = await mount(
      [
        {
          id: "b",
          name: "gitlab.gitlab_comment",
          input: JSON.stringify({ kind: "merge_request", number: 12, body: "Looks good to me" }),
          output: "ok",
          ok: true,
        },
      ],
      {},
      false,
      60,
      30,
    );
    const row = rowWith(t.view.frame(), "gitlab");
    expect(row).toContain("\u25b8");
    expect(row).toContain("\u2713");
  });
});

describe("a read card at 45 columns", () => {
  it.each([false, true])(
    "names the call by its tool, never by a Stop label (graphics %s)",
    async (graphics) => {
      const t = await mount(
        [
          {
            id: "r",
            name: "read",
            input: JSON.stringify({ path: "package.json" }),
            output: "{}",
            ok: true,
          },
        ],
        {},
        graphics,
        60,
        45,
      );
      const row = rowWith(t.view.frame(), "package.json");
      expect(row).toContain("read");
      expect(row).not.toContain("Stop");
    },
  );
});
