import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clipboardTool,
  writeWithTool,
} from "../../../../../apps/sypi/src/features/tool-cards/clipboard-tool.ts";
import {
  copyMessage,
  writeClipboard,
} from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";

type Terminal = Parameters<typeof writeClipboard>[1]["terminal"];
const terminal = (receipt: Record<string, unknown>) => {
  const write = vi.fn<() => Promise<unknown>>(() => Promise.resolve(receipt));
  return { write, terminal: { write } as unknown as Terminal };
};
const sent = { ok: true, transport: "osc52", acceptance: "unconfirmed" };

const noTool = () => Promise.resolve(false);

let folder: string | undefined;
afterEach(() => {
  if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});

describe("what became of a copy", () => {
  it("uses this machine's tool and leaves the terminal alone", async () => {
    const t = terminal(sent);
    const tool = vi.fn<(text: string) => Promise<boolean>>(() => Promise.resolve(true));
    expect(await writeClipboard("a", { terminal: t.terminal, local: true, tool })).toEqual({
      kind: "copied",
    });
    expect(tool).toHaveBeenCalledWith("a");
    expect(t.write).not.toHaveBeenCalled();
  });
  it("never uses the tool when the person sits at another machine", async () => {
    const t = terminal(sent);
    const tool = vi.fn<(text: string) => Promise<boolean>>(() => Promise.resolve(true));
    expect(await writeClipboard("a", { terminal: t.terminal, local: false, tool })).toEqual({
      kind: "sent",
    });
    expect(tool).not.toHaveBeenCalled();
  });
  it("asks the terminal when the tool fails, and does not call that copied", async () => {
    const t = terminal(sent);
    expect(await writeClipboard("a", { terminal: t.terminal, local: true, tool: noTool })).toEqual({
      kind: "sent",
    });
  });
  it("tells tmux, an expected write and a refusal apart", async () => {
    const outcome = (receipt: Record<string, unknown>) =>
      writeClipboard("a", { terminal: terminal(receipt).terminal, local: false });
    expect(await outcome({ ...sent, transport: "tmux-buffer" })).toEqual({ kind: "tmux" });
    expect(await outcome({ ...sent, acceptance: "expected" })).toEqual({ kind: "copied" });
    expect(await outcome({ ok: false, message: "too long" })).toEqual({
      kind: "failed",
      reason: "too long",
    });
  });
  it("still names a failure when the copied toast is off", () => {
    const text = { copied: "", copiedTmux: "T", copySent: "S", copyFailed: "No: {reason}" };
    expect(copyMessage({ kind: "sent" }, text)).toBe("");
    expect(copyMessage({ kind: "failed", reason: "too long" }, text)).toBe("No: too long");
  });
});

describe("the clipboard tool", () => {
  it("is chosen by the display, and there is none without one", () => {
    expect(clipboardTool("linux", { WAYLAND_DISPLAY: "w", DISPLAY: ":0" })?.[0]).toBe("wl-copy");
    expect(clipboardTool("linux", { DISPLAY: ":0" })?.[0]).toBe("xclip");
    expect(clipboardTool("linux", {})).toBeUndefined();
  });
  it("hands over the whole text, and reports a missing, failing or stuck tool", async () => {
    folder = mkdtempSync(join(tmpdir(), "sypi-copy-"));
    const file = join(folder, "out");
    const text = "h\u00e9 \u4f60\n".repeat(20_000);
    const save = `process.stdin.pipe(require("fs").createWriteStream(${JSON.stringify(file)}))`;
    expect(await writeWithTool(text, [process.execPath, ["-e", save]], 20_000)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(await writeWithTool("a", [join(folder, "none"), []])).toBe(false);
    expect(await writeWithTool("a", [process.execPath, ["-e", "process.exit(3)"]], 20_000)).toBe(
      false,
    );
    expect(
      await writeWithTool("a", [process.execPath, ["-e", "setInterval(() => 0, 1000)"]], 300),
    ).toBe(false);
  });
});
