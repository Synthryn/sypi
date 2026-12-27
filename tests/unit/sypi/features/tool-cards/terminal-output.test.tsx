import { afterEach, expect, it } from "vitest";
import { mount, toggle, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

/** What the runtime stores for a control character: the six letters, not the byte. */
const esc = (code: string) => `\\u00${code}`;
const command = JSON.stringify({ executable: "/usr/bin/make", argv: ["all"], cwd: "." });

async function card(output: string, more: object = { ok: true, exitCode: 0 }) {
  const m = await mount([{ id: "c1", name: "command", input: command, output, ...more }]);
  if (!m.view.frame().includes("make all") || m.view.frame().includes("show")) {
    await toggle(m, /make all/u);
  }
  return m.view.frame();
}

it("draws stored colour codes, carriage returns and CRLF as a terminal would", async () => {
  const frame = await card(
    `${esc("1b")}[32mgreen${esc("1b")}[0m one${esc("0d")}\nloading 10%${esc("0d")}loading 100%\nlast`,
  );
  expect(frame).not.toContain("\\u00");
  expect(frame).toContain("green one");
  expect(frame).toContain("loading 100%");
  expect(frame).not.toContain("loading 10%");
  expect(frame).toContain("last");
});

it("says binary output in one line", async () => {
  const frame = await card(`PNG${esc("00")}${esc("01")}rest-of-the-file`);
  expect(frame).toContain("binary output");
  expect(frame).not.toContain("rest-of-the-file");
});

it("says Running, with the command line, while the call runs", async () => {
  const frame = await card("", {});
  expect(frame).toContain("Running");
  expect(frame).toContain("make all");
});

it("masks a key that a colour code or a carriage return splits, and leaves no code behind", async () => {
  const [head, tail] = ["ghp_AbCdEfGhIjKlMnOp", "QrStUvWxYz0123456789"];
  const frame = await card(
    [
      `a ${head}${esc("1b")}[31m${tail}`,
      `b ${head}${esc("1b")}(B${tail}`,
      `xxxx${head}${esc("0d")}c ${head}${tail}`,
      `${esc("1b")}[32mplain${esc("1b")}(B end`,
    ].join("\n"),
  );
  expect(frame).not.toContain(tail);
  expect(frame).toContain("plain end");
});
