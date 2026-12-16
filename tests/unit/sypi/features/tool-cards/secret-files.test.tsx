import { afterEach, describe, expect, it } from "vitest";
import { mount, toggle, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const ENV = "HOST=db.internal\nNEIGHBOUR=plainvalue42\n";

const read = (path: string) => ({
  id: "r1",
  name: "read",
  input: JSON.stringify({ path }),
  output: ENV,
  ok: true,
});

describe("cards of a secret file", () => {
  it("shows a read of an environment file with its keys and no values", async () => {
    const m = await mount([read(".env")], { tools: { collapsedRead: false } });
    const frame = m.view.frame();
    expect(frame).toContain("NEIGHBOUR=[redacted]");
    expect(frame).not.toContain("plainvalue42");
  });

  it("shows a read of another file as written", async () => {
    const m = await mount([read("notes.txt")], { tools: { collapsedRead: false } });
    expect(m.view.frame()).toContain("NEIGHBOUR=plainvalue42");
  });

  it("masks the written content of a write", async () => {
    const write = {
      id: "w1",
      name: "write",
      input: JSON.stringify({ path: ".env.local", content: ENV }),
      output: "ok",
      ok: true,
    };
    const m = await mount([write]);
    await toggle(m, /write/u);
    const frame = m.view.frame();
    expect(frame).toContain("HOST=[redacted]");
    expect(frame).not.toContain("plainvalue42");
  });

  it("masks a plain value of an edit, with the user's mask and globs", async () => {
    const edit = {
      id: "e1",
      name: "edit",
      input: JSON.stringify({ path: "a.cfg", oldText: "MODE=dev", newText: "MODE=prod" }),
      ok: true,
    };
    const frame = (
      await mount([edit], {
        redaction: { secretFiles: ["*.cfg"] },
        approvals: { redactMask: "<h>" },
      })
    ).view.frame();
    expect(frame).toContain("MODE=<h>");
    expect(frame).not.toContain("MODE=prod");
  });
});
