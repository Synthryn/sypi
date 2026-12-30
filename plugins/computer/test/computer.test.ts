import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Computer } from "../src/computer.ts";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import {
  captureArgv,
  parseCombo,
  parseList,
  parseTree,
  permissionMessage,
  permissionProblem,
  renderTree,
  SCREENCAPTURE,
  type TreeNode,
} from "../src/macos.ts";
import { run, type Outcome, type Run } from "../src/run.ts";

const ok = (stdout = "", extra: Partial<Outcome> = {}): Outcome => ({
  code: 0,
  stdout,
  stderr: "",
  timedOut: false,
  aborted: false,
  ...extra,
});
const dir = () => mkdtempSync(join(tmpdir(), "computer-"));
const cfg = (over: Partial<Configuration> = {}): Configuration => ({
  ...DEFAULTS,
  pauseMs: 0,
  ...over,
});

function fake(reply: (argv: readonly string[]) => Outcome = () => ok("ok")) {
  const calls: (readonly string[])[] = [];
  const exec: Run = async (argv) => {
    calls.push(argv);
    return reply(argv);
  };
  return { calls, exec };
}
const click = { type: "click", x: 10, y: 20 };

describe("approval grant", () => {
  it("refuses input and clipboard writes with the grant off, and runs them with it on", async () => {
    const off = fake();
    const refused = await new Computer(off.exec, dir(), "darwin").control(
      { actions: [click, { type: "clipboard_write", text: "x" }] },
      cfg(),
    );
    expect(refused.status).toBe("refused");
    expect(off.calls).toEqual([]);

    const on = fake();
    const done = await new Computer(on.exec, dir(), "darwin").control(
      { actions: [click, { type: "clipboard_write", text: "x" }] },
      cfg({ allowControl: true }),
    );
    expect(done.status).toBe("done");
    expect(on.calls).toHaveLength(2);
    expect(on.calls[0]?.[0]).toBe("/usr/bin/osascript");
    expect(on.calls[1]?.[0]).toBe("/usr/bin/pbcopy");
  });

  it("keeps looking separately consentable: reads and clipboard reads each have their own switch", async () => {
    const f = fake();
    const pc = new Computer(f.exec, dir(), "darwin");
    expect((await pc.read({ action: "list" }, cfg())).status).toBe("refused");
    expect((await pc.read({ action: "clipboard_read" }, cfg({ allowRead: true }))).status).toBe(
      "refused",
    );
    expect(
      (await pc.read({ action: "clipboard_read" }, cfg({ allowClipboardRead: true }))).status,
    ).toBe("done");
    expect(f.calls.map((c) => c[0])).toEqual(["/usr/bin/pbpaste"]);
  });

  it("is refused off macOS with a plain message", async () => {
    const f = fake();
    const answer = await new Computer(f.exec, dir(), "linux").control(
      { actions: [click] },
      cfg({ allowControl: true }),
    );
    expect(answer).toMatchObject({
      status: "refused",
      text: expect.stringContaining("only supported on macOS"),
    });
    expect(f.calls).toEqual([]);
  });

  it("rejects malformed and oversized queues before anything runs", async () => {
    const f = fake();
    const pc = new Computer(f.exec, dir(), "darwin");
    const on = cfg({ allowControl: true, maxActions: 2 });
    expect((await pc.control({ actions: [click, click, click] }, on)).status).toBe("refused");
    expect((await pc.control({ actions: [{ type: "key", keys: "hyper+x" }] }, on)).status).toBe(
      "refused",
    );
    expect((await pc.control({ actions: [{ type: "click", x: 1.5, y: 2 }] }, on)).status).toBe(
      "refused",
    );
    expect(f.calls).toEqual([]);
  });
});

describe("hard stop", () => {
  it("cancels the running action and drops the queue", async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    const exec: Run = async (argv, { signal }) => {
      seen.push(argv[0] ?? "");
      controller.abort(); // the person cancels during the first action
      return ok("", { aborted: signal?.aborted === true });
    };
    const statuses: (string | undefined)[] = [];
    const answer = await new Computer(exec, dir(), "darwin").control(
      { actions: [click, click, click] },
      cfg({ allowControl: true }),
      controller.signal,
      async (text) => void statuses.push(text),
    );
    expect(answer.status).toBe("cancelled");
    expect(answer.text).toContain("rest was dropped");
    expect(seen).toHaveLength(1);
    expect(statuses.at(-1)).toBeUndefined();
  });

  it("does not start anything when already stopped, and the real runner kills its program", async () => {
    const f = fake();
    const stopped = AbortSignal.abort();
    const answer = await new Computer(f.exec, dir(), "darwin").control(
      { actions: [click] },
      cfg({ allowControl: true }),
      stopped,
    );
    expect(answer.status).toBe("cancelled");
    expect(f.calls).toEqual([]);

    const controller = new AbortController();
    const sleeper = [process.execPath, "-e", "setTimeout(() => {}, 30_000)"];
    const pending = run(sleeper, { timeoutMs: 60_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    // A null code means it was killed: a runner that only reports the abort exits 0.
    expect(await pending).toMatchObject({ aborted: true, timedOut: false, code: null });
  });
});

const tree = (n: number): TreeNode => ({
  role: "Application",
  name: "App",
  children: Array.from({ length: n }, (_, i) => ({
    role: "Button",
    name: `b${i}`,
    children: [{ role: "Text", name: "deep" }],
  })),
});

describe("accessibility tree", () => {
  it("cuts at the node limit and says so", () => {
    const out = renderTree(tree(50), { depth: 5, nodes: 10, chars: 10_000 });
    expect(out.truncated).toBe(true);
    expect(
      out.text.split("\n").filter((l) => l.trim().startsWith("Button")).length,
    ).toBeLessThanOrEqual(9);
    expect(out.text).toContain("[truncated at 5 levels, 10 nodes");
  });
  it("cuts at depth and at characters, and leaves a small tree whole", () => {
    expect(renderTree(tree(2), { depth: 1, nodes: 100, chars: 10_000 }).text).not.toContain("deep");
    expect(renderTree(tree(200), { depth: 5, nodes: 10_000, chars: 300 }).text.length).toBeLessThan(
      500,
    );
    const whole = renderTree(tree(2), { depth: 5, nodes: 100, chars: 10_000 });
    expect(whole.truncated).toBe(false);
    expect(whole.text).toContain("deep");
  });
  it("end to end: parses what the script printed and bounds it again", async () => {
    const f = fake(() => ok(JSON.stringify(tree(100))));
    const answer = await new Computer(f.exec, dir(), "darwin").read(
      { action: "accessibility_tree" },
      cfg({ allowRead: true, treeNodes: 10 }),
    );
    expect(answer.text).toContain("Partial tree");
    expect(answer.text).toContain("[truncated");
  });
});

describe("missing permission", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("names the System Settings pane for each permission", () => {
    expect(permissionMessage("accessibility")).toContain("Privacy & Security > Accessibility");
    expect(permissionMessage("screen")).toContain("Screen & System Audio Recording");
    expect(permissionMessage("automation")).toContain("Automation");
  });
  it("tells which permission an error output means", () => {
    expect(permissionProblem("execution error: Error: AX_DENIED (-2700)")).toBe("accessibility");
    expect(
      permissionProblem(
        "System Events got an error: osascript is not allowed assistive access. (-25211)",
      ),
    ).toBe("accessibility");
    expect(permissionProblem("Not authorized to send Apple events to System Events. (-1743)")).toBe(
      "automation",
    );
    expect(permissionProblem("screencapture: could not create image from display 1")).toBe(
      "screen",
    );
    expect(permissionProblem("something else")).toBeUndefined();
  });
  it("names the command sandbox that may have caused a refusal or a failure", async () => {
    vi.stubEnv("SYPI_PLUGIN_SANDBOX_NOTE", "held by the sandbox");
    for (const stderr of ["Not authorized to send Apple events. (-1743)", "something else"]) {
      const pc = new Computer(fake(() => ({ ...ok(), code: 1, stderr })).exec, dir(), "darwin");
      for (const answer of [
        await pc.control({ actions: [click] }, cfg({ allowControl: true })),
        await pc.read({ action: "screenshot" }, cfg({ allowRead: true })),
      ])
        expect(answer.text).toContain("held by the sandbox");
    }
  });
  it("reaches the model as a refusal, not a silent failure", async () => {
    const denied = fake(() => ({
      ...ok(),
      code: 1,
      stderr: "execution error: Error: AX_DENIED (-2700)",
    }));
    const pc = new Computer(denied.exec, dir(), "darwin");
    const answer = await pc.control({ actions: [click] }, cfg({ allowControl: true }));
    expect(answer).toMatchObject({
      status: "refused",
      text: expect.stringContaining("Accessibility"),
    });
    const shot = fake(() => ({
      ...ok(),
      code: 1,
      stderr: "could not create image from display 1",
    }));
    const seen = await new Computer(shot.exec, dir(), "darwin").read(
      { action: "screenshot" },
      cfg({ allowRead: true }),
    );
    expect(seen).toMatchObject({ status: "refused", text: expect.stringContaining("Screen") });
  });
  it("warns from the window list when no title is visible", async () => {
    const list = {
      displays: [{ id: 1, x: 0, y: 0, width: 100, height: 100, main: true }],
      windows: [
        { id: 1, app: "A", pid: 1, title: "", x: 0, y: 0, width: 10, height: 10 },
        { id: 2, app: "B", pid: 2, title: "", x: 0, y: 0, width: 10, height: 10 },
      ],
    };
    const f = fake(() => ok(JSON.stringify(list)));
    const answer = await new Computer(f.exec, dir(), "darwin").read(
      { action: "list" },
      cfg({ allowRead: true }),
    );
    expect(answer.text).toContain("Screen Recording is not granted");
  });
});

describe("parsing", () => {
  it("builds screencapture arguments for display, window and region", () => {
    expect(captureArgv({ kind: "display", display: 2 }, "/t/a.png", false)).toEqual([
      SCREENCAPTURE,
      "-x",
      "-D",
      "2",
      "-t",
      "png",
      "/t/a.png",
    ]);
    expect(captureArgv({ kind: "window", windowId: 7 }, "/t/a.png", true)).toEqual([
      SCREENCAPTURE,
      "-x",
      "-C",
      "-l",
      "7",
      "-o",
      "-t",
      "png",
      "/t/a.png",
    ]);
    expect(
      captureArgv({ kind: "region", x: 1, y: 2, width: 30, height: 40 }, "/t/a.png", false),
    ).toContain("1,2,30,40");
  });
  it("reads the osascript window list and drops junk", () => {
    const parsed = parseList(
      JSON.stringify({
        displays: [{ id: 1, x: 0, y: 0, width: 1512, height: 982, main: true }, "junk"],
        windows: [
          { id: 5, app: "Safari", pid: 9, title: "Hi", x: 0, y: 25, width: 800, height: 600 },
          { id: 6, app: "Tiny", pid: 1, title: "", x: 0, y: 0, width: 1, height: 1 },
        ],
      }),
    );
    expect(parsed.displays).toHaveLength(1);
    expect(parsed.windows).toEqual([
      { id: 5, app: "Safari", pid: 9, title: "Hi", x: 0, y: 25, width: 800, height: 600 },
    ]);
    expect(() => parseList("not json")).toThrow("not readable");
    expect(() => parseTree("[]")).toThrow("not readable");
  });
  it("parses key combos", () => {
    expect(parseCombo("cmd+shift+4")).toEqual({ key: "4", using: ["command down", "shift down"] });
    expect(parseCombo("ctrl+alt+left")).toEqual({
      key: 123,
      using: ["control down", "option down"],
    });
    expect(parseCombo("Return")).toEqual({ key: 36, using: [] });
    expect(() => parseCombo("hyper+x")).toThrow("Unknown modifier");
    expect(() => parseCombo("cmd+nope")).toThrow("Unknown key");
  });
});

describe("screenshot", () => {
  it("returns the shrunk picture as an image result and removes its files", async () => {
    const d = dir();
    const jpeg = Buffer.from("ffd8ffc0000b080002000300010100ffd9", "hex");
    const exec: Run = async (argv) => {
      if (argv[0] === SCREENCAPTURE) writeFileSync(argv.at(-1) ?? "", "png");
      else if (argv[0] === "/usr/bin/sips") writeFileSync(argv.at(-1) ?? "", jpeg);
      else return ok(JSON.stringify({ displays: [], windows: [] }));
      return ok();
    };
    const answer = await new Computer(exec, d, "darwin").read(
      { action: "screenshot" },
      cfg({ allowRead: true }),
    );
    expect(answer).toMatchObject({
      status: "done",
      operation: "read-image",
      mimeType: "image/jpeg",
      data: jpeg.toString("base64"),
    });
    expect(readdirSync(d)).toEqual([]);
  });
});

// The one real check: needs macOS and Screen Recording permission for the terminal; skipped elsewhere.
describe.skipIf(process.platform !== "darwin")("real smoke (macOS)", () => {
  it("captures the main display with the real screencapture", async () => {
    const d = dir();
    const file = join(d, "main.png");
    const out = await run(captureArgv({ kind: "display", display: 1 }, file, false), {
      timeoutMs: 20_000,
    });
    expect(out.code, out.stderr).toBe(0);
    const bytes = readFileSync(file);
    expect(bytes.readUInt32BE(0)).toBe(0x89504e47);
  });
});
