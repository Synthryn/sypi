import { afterEach, describe, expect, it } from "vitest";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const done = { ok: true } as const;
const OPEN = { chat: { toolsOpen: "expanded" } };

describe("edit and write notices", () => {
  const notice = "src/gen.ts looks generated; edit its source instead.";
  const edit = {
    id: "e1",
    name: "edit",
    input: JSON.stringify({ path: "src/gen.ts", oldText: "a", newText: "b" }),
    output: JSON.stringify({ status: "completed", operation: "edit", revision: "r1", notice }),
    ...done,
  };

  it("shows the caution beside the diff of an edit, and the setting hides it", async () => {
    const m = await mount([edit], OPEN);
    expect(m.view.frame()).toContain("looks generated");
    await unmountCards();
    const hidden = await mount([edit], { ...OPEN, search: { showNotice: false } });
    expect(hidden.view.frame()).not.toContain("looks generated");
  });

  it("shows the caution of a write and nothing for a result without one", async () => {
    const write = {
      id: "w1",
      name: "write",
      input: JSON.stringify({ path: "src/gen.ts", content: "x = 1\n" }),
      output: JSON.stringify({
        status: "completed",
        operation: "write",
        mode: "replace",
        revision: "r",
        notice,
      }),
      ...done,
    };
    const m = await mount([write], OPEN);
    expect(m.view.frame()).toContain("looks generated");
    await unmountCards();
    const plain = await mount([
      {
        ...write,
        output: JSON.stringify({
          status: "completed",
          operation: "write",
          mode: "create",
          revision: "r",
        }),
      },
    ]);
    expect(plain.view.frame()).not.toContain("looks generated");
  });
});

describe("glob card", () => {
  const glob = (extra: object) => ({
    id: "g1",
    name: "glob",
    input: JSON.stringify({ pattern: "src/**/*.ts" }),
    output: JSON.stringify({
      status: "completed",
      operation: "glob",
      pattern: "src/**/*.ts",
      paths: ["src/a.ts", "src/b/c.ts"],
      entriesVisited: 9,
      truncated: false,
      timedOut: false,
      ...extra,
    }),
    ...done,
  });

  it("lists the paths with their count", async () => {
    const m = await mount([glob({})], OPEN);
    const frame = m.view.frame();
    expect(frame).toContain("2 paths");
    expect(frame).toContain("src/b/c.ts");
    expect(frame).not.toContain("ran out of time");
    expect(frame).not.toContain("more paths matched");
  });

  it("says when the list is cut or the walk timed out", async () => {
    const m = await mount([glob({ truncated: true, timedOut: true })], OPEN);
    expect(m.view.frame()).toContain("more paths matched than are listed");
    expect(m.view.frame()).toContain("ran out of time");
  });
});

describe("read results", () => {
  it("draws a picture the read tool returned, with its details", async () => {
    const png = samplePng(160, 100);
    const m = await mount(
      [
        {
          id: "r1",
          name: "read",
          input: JSON.stringify({ path: "shots/login.png" }),
          output: JSON.stringify({
            status: "completed",
            operation: "read-image",
            path: "shots/login.png",
            mimeType: "image/png",
            bytes: png.length,
            data: png.toString("base64"),
          }),
          ...done,
        },
      ],
      OPEN,
    );
    const frame = m.view.frame();
    expect(frame).toContain(`shots/login.png (image/png, ${png.length} bytes)`);
    expect(frame).toMatch(/160x100/u);
  });

  it("shows a folder read as its tree with the entry count and the cut-off", async () => {
    const m = await mount(
      [
        {
          id: "d1",
          name: "read",
          input: JSON.stringify({ path: "src" }),
          output: JSON.stringify({
            status: "completed",
            operation: "read-directory",
            path: "src",
            text: "src/\n  app.ts 2.0 KB\n  util/ (3 entries)",
            entries: 3,
            truncated: true,
          }),
          ...done,
        },
      ],
      OPEN,
    );
    const frame = m.view.frame();
    expect(frame).toContain("3 entries");
    expect(frame).toContain("app.ts 2.0 KB");
    expect(frame).toContain("cut at its entry limit");
  });
});
