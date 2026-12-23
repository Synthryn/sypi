import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserConsumer, configuration } from "../src/consumer.ts";
import { BrowserSession } from "../src/session.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-engine.mjs", import.meta.url));
const SITE = "127.0.0.1:4101";
const OTHER = "localhost:4101";
// Host names the fake engine treats as a public site and a second one; `rebound.example.test` resolves to loopback.
const PUB = "docs.example.test:4101";
const PUB2 = "other.example.test:4101";
const addresses: Record<string, string[]> = {
  "docs.example.test": ["93.184.216.34"],
  "other.example.test": ["93.184.216.35", "2606:2800:220:1::1"],
  "rebound.example.test": ["93.184.216.34", "127.0.0.1"],
  "meta.example.test": ["169.254.169.254"],
  "lan.example.test": ["10.0.0.7"],
  "mapped.example.test": ["::ffff:7f00:1"],
};
const resolveFake = async (hostname: string) => addresses[hostname] ?? [];
type Command = { method: string; params?: Record<string, unknown>; sessionId?: string };

let root = "";
let workspace = "";
let launcher = "";
let log = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-browser-feat-"));
  workspace = join(root, "work");
  mkdirSync(workspace);
  launcher = join(root, "fake-chrome");
  log = join(root, "engine.log");
  writeFileSync(
    launcher,
    `#!/bin/sh\nexport FAKE_ENGINE_LOG='${log}'\nexec '${process.execPath}' '${FIXTURE}' "$@"\n`,
  );
  chmodSync(launcher, 0o755);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const commands = (): Command[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Command)
    : [];
const sent = (method: string) => commands().filter((entry) => entry.method === method);

/** A consumer over the fake engine; `prompts` are the approvals the person was actually asked for. */
const rig = (settings: object = {}, hosts: string[] = [SITE, OTHER], reset = true) => {
  if (reset) rmSync(log, { force: true });
  const prompts: string[] = [];
  const denied = new Set<string>();
  const remembered = new Set<string>();
  let last = "";
  const request = (async (method: string, params: { effect?: { url: string } }) => {
    if (method === "host.effect.admit") {
      last = params.effect?.url ?? "";
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    const origin = new URL(last).host;
    if (!remembered.has(origin)) {
      prompts.push(last);
      if (denied.has(last)) return { status: "refused", effects: "none" };
      remembered.add(origin);
    }
    return { status: "completed", effects: "none" };
  }) as unknown as ConstructorParameters<typeof BrowserConsumer>[1];
  const session = new BrowserSession(15000);
  const config = configuration({
    engine: { executable: launcher },
    navigationTimeoutMs: 60_000,
    ...settings,
    destinations: Object.fromEntries(
      hosts.map((host) => [host, { destinationId: "docs", destinationRevision: "r1" }]),
    ),
  });
  const consumer = new BrowserConsumer("i", request, config, session, workspace, resolveFake);
  return {
    session,
    prompts,
    denied,
    call: (tool: string, input: object = {}) => consumer.invoke("o", tool, input as never),
  };
};
const page = (path: string, host = SITE) => `http://${host}${path}`;

describe("defaults", () => {
  it("is headless, declares only /browser and keeps uploads on ask", () => {
    const config = configuration({});
    expect(config).toMatchObject({ headless: true, allowUploads: "ask", consoleMaxLines: 200 });
    expect(config.attachUrl).toBeUndefined();
    expect(manifest.commands.map((command) => command.name)).toEqual(["browser"]);
    expect(manifest.settings.find((field) => field.id === "headless")).toMatchObject({
      default: true,
    });
  });
});

describe("snapshot refs", () => {
  it("are stable, drive click and type, and are retired by a navigation", async () => {
    const r = rig();
    try {
      await r.call("browser.open", { url: page("/form") });
      const first = (await r.call("browser.snapshot")) as { tree: string; refs: number };
      expect(first.tree).toContain('- button "Go" [ref=e1]');
      expect(first.tree).toContain('- textbox "Your name" [ref=e2]');
      expect(first.tree).toContain('- link "Docs" [ref=e3]');
      expect(first.tree).toContain('- StaticText "Plain words"');
      expect(((await r.call("browser.snapshot")) as { tree: string }).tree).toBe(first.tree);

      expect(await r.call("browser.click", { ref: "e1" })).toMatchObject({
        note: expect.stringContaining("Clicked <button> Go"),
      });
      expect(sent("DOM.resolveNode").at(-1)?.params).toEqual({ backendNodeId: 11 });
      // The box's middle, from the engine's quads, not the page script's guess.
      expect(
        sent("Input.dispatchMouseEvent").find((c) => c.params?.["type"] === "mousePressed")?.params,
      ).toMatchObject({ x: 20, y: 30 });
      await r.call("browser.type", { ref: "e2", value: "Ada" });
      expect(sent("Input.insertText").at(-1)?.params).toEqual({ text: "Ada" });

      await expect(r.call("browser.click", { ref: "e99" })).rejects.toThrow(/Unknown ref e99/u);
      await expect(r.call("browser.click", { ref: "e1", selector: "b" })).rejects.toThrow(
        /Give exactly one/u,
      );

      await r.call("browser.open", { url: page("/other") });
      await expect(r.call("browser.click", { ref: "e1" })).rejects.toThrow(
        /no longer valid: the page navigated/u,
      );
      // A new snapshot gives refs that work again, never reusing the retired numbers.
      const again = (await r.call("browser.snapshot")) as { tree: string };
      expect(again.tree).toContain('- button "Go" [ref=e4]');
      await r.call("browser.click", { ref: "e4" });
    } finally {
      await r.session.close();
    }
  }, 30000);
});

describe("console", () => {
  it("returns messages and page errors, clears on request and keeps only the newest lines", async () => {
    const r = rig();
    try {
      await r.call("browser.open", { url: page("/console") });
      const seen = (await r.call("browser.console", { clear: true })) as {
        entries: { level: string; text: string }[];
        dropped: number;
      };
      expect(seen.entries).toEqual([
        { level: "log", text: "hello 42" },
        { level: "warn", text: "Object" },
        { level: "exception", text: `Error: boom (${page("/console")}:3)` },
        { level: "error", text: "Failed to load resource" },
      ]);
      expect(await r.call("browser.console")).toMatchObject({ entries: [], dropped: 0 });

      await r.call("browser.open", { url: page("/flood") });
      expect(((await r.call("browser.console")) as { entries: unknown[] }).entries).toHaveLength(
        30,
      );
    } finally {
      await r.session.close();
    }
    const small = rig({ consoleMaxLines: 10 });
    try {
      await small.call("browser.open", { url: page("/flood") });
      const result = (await small.call("browser.console")) as {
        entries: { text: string }[];
        dropped: number;
      };
      expect(result.entries.map((entry) => entry.text)).toEqual(
        Array.from({ length: 10 }, (_, n) => String(21 + n)),
      );
      expect(result.dropped).toBe(20);
    } finally {
      await small.session.close();
    }
  }, 30000);
});

describe("attaching to the person's browser", () => {
  const attachRig = async (extra: object = {}) => {
    rmSync(log, { force: true });
    const child = spawn(process.execPath, [FIXTURE], {
      env: { ...process.env, FAKE_ENGINE_LOG: log },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const port = await new Promise<number>((resolve) =>
      child.stderr.on("data", (bytes: Buffer) => {
        const found = /127\.0\.0\.1:(\d+)/u.exec(bytes.toString());
        if (found) resolve(Number(found[1]));
      }),
    );
    const origin = `http://127.0.0.1:${port}`;
    return {
      child,
      origin,
      probe: `${origin}/json/version`,
      r: rig({ attachUrl: origin, ...extra }, [SITE, `127.0.0.1:${port}`], false),
    };
  };
  it("only accepts a loopback address", () => {
    for (const bad of [
      "http://192.168.1.5:9222",
      "http://127.0.0.1.evil.example:9222",
      "https://localhost:9222",
      "ws://127.0.0.1:9222",
    ])
      expect(() => configuration({ attachUrl: bad }), bad).toThrow(/attachUrl/u);
    for (const good of ["http://127.0.0.1:9222", "http://[::1]:9222", "http://localhost:9222"])
      expect(configuration({ attachUrl: good }).attachUrl).toBe(good);
  });
  it("asks before attaching, opens only its own tabs and leaves the browser running on close", async () => {
    const { child, probe, r } = await attachRig({ allowedHosts: [PUB] });
    try {
      await r.call("browser.open", { url: page("/form", PUB) });
      // The page host is allowed, the attach is not: it is confirmed on its own.
      expect(r.prompts).toEqual([probe]);
      expect(sent("launch")).toHaveLength(1);
      expect(sent("Target.createTarget")[0]?.params).toMatchObject({ background: true });
      // No browser-wide auto-attach, so the person's own windows are never touched.
      const autoAttach = sent("Target.setAutoAttach");
      expect(autoAttach).toHaveLength(1);
      expect(autoAttach.every((entry) => entry.sessionId !== undefined)).toBe(true);
      expect(await r.call("browser.close")).toEqual({ closed: true });
      expect(sent("Target.closeTarget")).toHaveLength(1);
      expect(sent("Browser.close")).toHaveLength(0);
      expect(() => process.kill(child.pid as number, 0)).not.toThrow();
    } finally {
      await r.session.close();
      child.kill();
    }
  }, 30000);
  it("does nothing when the person declines the attach", async () => {
    const { child, probe, r } = await attachRig();
    try {
      r.denied.add(probe);
      await expect(r.call("browser.open", { url: page("/form") })).rejects.toThrow(/refused/u);
      expect(sent("Target.createTarget")).toHaveLength(0);
    } finally {
      await r.session.close();
      child.kill();
    }
  }, 30000);
});

describe("allowedHosts", () => {
  it("skips the prompt for listed hosts while a redirect to an unlisted host still asks", async () => {
    const asking = rig({}, [PUB, PUB2]);
    try {
      await asking.call("browser.open", { url: page("/hop", PUB) });
      expect(asking.prompts.map((url) => new URL(url).host)).toEqual([PUB, PUB2]);
    } finally {
      await asking.session.close();
    }
    const listed = rig({ allowedHosts: [PUB] }, [PUB2]);
    try {
      await listed.call("browser.open", { url: page("/hop", PUB) });
      expect(listed.prompts.map((url) => new URL(url).host)).toEqual([PUB2]);
      const before = sent("Input.dispatchMouseEvent").length;
      await listed.call("browser.click", { text: "Go" });
      expect(sent("Input.dispatchMouseEvent").length).toBeGreaterThan(before);
      expect(listed.prompts).toHaveLength(1);
    } finally {
      await listed.session.close();
    }
    // The redirect target is refused by the person: the load is blocked, listing the first host changes nothing.
    const refused = rig({ allowedHosts: [PUB] }, [PUB2]);
    try {
      refused.denied.add(`http://${PUB2}/landed`);
      await expect(refused.call("browser.open", { url: page("/hop", PUB) })).rejects.toThrow(
        /Navigation failed/u,
      );
    } finally {
      await refused.session.close();
    }
    const both = rig({ allowedHosts: `${PUB}, ${PUB2}` }, []);
    try {
      await both.call("browser.open", { url: page("/hop", PUB) });
      expect(both.prompts).toEqual([]);
    } finally {
      await both.session.close();
    }
  }, 60000);
  it("never skips the address check: a listed host that resolves inside the machine or LAN is refused", async () => {
    for (const host of ["rebound", "meta", "lan", "mapped"]) {
      const name = `${host}.example.test:4101`;
      const r = rig({ allowedHosts: [name] }, []);
      try {
        await expect(r.call("browser.open", { url: page("/form", name) })).rejects.toThrow(
          /loopback, private or link-local/u,
        );
        expect(sent("Page.navigate")).toHaveLength(0);
        expect(r.prompts).toEqual([]);
      } finally {
        await r.session.close();
      }
    }
    // Control: the same setting with a host that resolves publicly loads without a prompt.
    const ok = rig({ allowedHosts: [PUB] }, []);
    try {
      await ok.call("browser.open", { url: page("/form", PUB) });
      expect(sent("Page.navigate")).toHaveLength(1);
      expect(ok.prompts).toEqual([]);
    } finally {
      await ok.session.close();
    }
  }, 60000);
  it("refuses entries that are addresses or localhost, and accepts host names", () => {
    for (const bad of [
      "127.0.0.1:9222",
      "localhost:3000",
      "localhost",
      "app.localhost",
      "169.254.169.254",
      "[::1]:80",
      "10.0.0.1",
    ])
      expect(() => configuration({ allowedHosts: bad }), bad).toThrow(/allowedHosts/u);
    expect(
      configuration({ allowedHosts: "docs.example.org, api.example.org:8443" }).allowedHosts,
    ).toEqual(["docs.example.org", "api.example.org:8443"]);
  });
});

describe("file uploads", () => {
  it("send only files inside the workspace, and not at all when denied", async () => {
    writeFileSync(join(workspace, "a.txt"), "hello");
    const outside = join(root, "secret.txt");
    writeFileSync(outside, "nope");
    symlinkSync(outside, join(workspace, "link.txt"));
    mkdirSync(join(workspace, "dir"));
    const r = rig();
    try {
      await r.call("browser.open", { url: page("/form") });
      const attached = () => sent("DOM.setFileInputFiles");
      await r.call("browser.upload", { selector: "#FILE", paths: ["a.txt"] });
      expect(attached().at(-1)?.params?.["files"]).toEqual([
        realpathSync(join(workspace, "a.txt")),
      ]);
      await r.call("browser.upload", { selector: "#FILE", paths: [join(workspace, "a.txt")] });
      expect(attached()).toHaveLength(2);

      for (const path of [outside, "../secret.txt", "link.txt"])
        await expect(
          r.call("browser.upload", { selector: "#FILE", paths: [path] }),
        ).rejects.toThrow(/outside the files/u);
      await expect(r.call("browser.upload", { selector: "#FILE", paths: ["dir"] })).rejects.toThrow(
        /not a file/u,
      );
      await expect(
        r.call("browser.upload", { selector: "#FILE", paths: ["missing.txt"] }),
      ).rejects.toThrow(/No such file/u);
      await expect(
        r.call("browser.upload", { selector: "#plain", paths: ["a.txt"] }),
      ).rejects.toThrow(/not a file input/u);
      expect(attached()).toHaveLength(2);
    } finally {
      await r.session.close();
    }
    const denied = rig({ allowUploads: "deny" });
    try {
      await denied.call("browser.open", { url: page("/form") });
      await expect(
        denied.call("browser.upload", { selector: "#FILE", paths: ["a.txt"] }),
      ).rejects.toThrow(/turned off/u);
      expect(sent("DOM.setFileInputFiles")).toHaveLength(0);
    } finally {
      await denied.session.close();
    }
  }, 30000);
});

describe("JavaScript dialogs", () => {
  it("end the click's wait, block the page until answered, then accept with prompt text", async () => {
    const r = rig();
    try {
      await r.call("browser.open", { url: page("/dialog") });
      const clicked = (await r.call("browser.click", { text: "Go" })) as { note: string };
      expect(clicked.note).toMatch(/confirm dialog is open: "Delete everything\?"/u);
      await expect(r.call("browser.read")).rejects.toThrow(/JavaScript dialog is open/u);
      await expect(r.call("browser.click", { text: "Go" })).rejects.toThrow(/browser\.dialog/u);

      await expect(r.call("browser.dialog", { action: "dismiss", text: "x" })).rejects.toThrow(
        /Invalid text/u,
      );
      expect(await r.call("browser.dialog", { action: "dismiss" })).toMatchObject({
        note: expect.stringContaining("Dismissed the confirm dialog"),
      });
      expect(sent("Page.handleJavaScriptDialog").at(-1)?.params).toEqual({ accept: false });
      expect(await r.call("browser.read")).toMatchObject({ title: "Fake Page" });
      await expect(r.call("browser.dialog", { action: "accept" })).rejects.toThrow(
        /No JavaScript dialog/u,
      );

      await r.call("browser.click", { text: "Go" });
      await r.call("browser.dialog", { action: "accept", text: "Ada" });
      expect(sent("Page.handleJavaScriptDialog").at(-1)?.params).toEqual({
        accept: true,
        promptText: "Ada",
      });
    } finally {
      await r.session.close();
    }
  }, 30000);
});

describe("frames and drag", () => {
  it("target an iframe by handle and drag between elements", async () => {
    const r = rig();
    try {
      await r.call("browser.open", { url: page("/form") });
      expect(await r.call("browser.frames")).toMatchObject({
        frames: [
          { frame: "f0", name: "" },
          { frame: "f1", parent: "f0", name: "inner" },
        ],
      });
      await r.call("browser.click", { selector: "#in", frame: "f1" });
      expect(sent("Page.createIsolatedWorld").at(-1)?.params).toMatchObject({ frameId: "F2" });
      expect(
        sent("Runtime.evaluate").find((c) => c.params?.["returnByValue"] === false)?.params,
      ).toMatchObject({
        contextId: 7,
      });
      await expect(r.call("browser.click", { selector: "#in", frame: "f9" })).rejects.toThrow(
        /Unknown frame f9/u,
      );
      const inner = (await r.call("browser.snapshot", { frame: "f1" })) as { tree: string };
      expect(sent("Accessibility.getFullAXTree").at(-1)?.params).toEqual({ frameId: "F2" });
      expect(inner.tree).toContain('- button "Inside"');

      await r.call("browser.snapshot");
      const before = sent("Input.dispatchMouseEvent").length;
      await r.call("browser.drag", { from: { ref: "e1" }, to: { selector: "#target" } });
      expect(
        sent("Input.dispatchMouseEvent")
          .slice(before)
          .map((c) => c.params?.["type"]),
      ).toEqual(["mouseMoved", "mousePressed", "mouseMoved", "mouseMoved", "mouseReleased"]);
      await expect(
        r.call("browser.drag", { from: { ref: "e1", selector: "b" }, to: { selector: "#t" } }),
      ).rejects.toThrow(/Give exactly one/u);
      await expect(
        r.call("browser.drag", { from: { ref: "e1" }, to: { selector: "#t", extra: "x" } }),
      ).rejects.toThrow(/Invalid drag endpoint/u);
    } finally {
      await r.session.close();
    }
  }, 30000);
});

describe("downloads, viewport, screenshots, freezing and the window mode", () => {
  it("refuses downloads on every tab by default, and saves to the workspace when allowed", async () => {
    const denied = rig();
    try {
      await denied.call("browser.open", { url: page("/form") });
      await denied.call("browser.open", { url: page("/form"), newTab: true });
      expect(sent("Page.setDownloadBehavior").map((entry) => entry.params)).toEqual([
        { behavior: "deny" },
        { behavior: "deny" },
      ]);
    } finally {
      await denied.session.close();
    }
    const allowed = rig({ allowDownloads: "allow" });
    try {
      await allowed.call("browser.open", { url: page("/form") });
      expect(sent("Page.setDownloadBehavior").at(-1)?.params).toEqual({
        behavior: "allow",
        downloadPath: join(workspace, ".sypi", "downloads"),
      });
    } finally {
      await allowed.session.close();
    }
  }, 30000);
  it("emulates a phone viewport, validates sizes and resets to the desktop size", async () => {
    const r = rig();
    try {
      await r.call("browser.open", { url: page("/form") });
      await expect(r.call("browser.viewport", { width: 50, height: 800 })).rejects.toThrow(
        /width and height/u,
      );
      await expect(r.call("browser.viewport", { reset: true, width: 400 })).rejects.toThrow(
        /reset takes no other/u,
      );
      await r.call("browser.viewport", {
        width: 390,
        height: 844,
        deviceScaleFactor: 3,
        mobile: true,
      });
      expect(sent("Emulation.setDeviceMetricsOverride").at(-1)?.params).toEqual({
        width: 390,
        height: 844,
        deviceScaleFactor: 3,
        mobile: true,
      });
      expect(sent("Emulation.setTouchEmulationEnabled").at(-1)?.params).toEqual({ enabled: true });
      await r.call("browser.viewport", { reset: true });
      expect(sent("Emulation.setDeviceMetricsOverride").at(-1)?.params).toEqual({
        width: 1024,
        height: 768,
        deviceScaleFactor: 1,
        mobile: false,
      });
    } finally {
      await r.session.close();
    }
  }, 30000);
  it("also saves screenshots to screenshotDir, and refuses a relative folder outside the workspace", async () => {
    const dir = join(root, "shots");
    const r = rig({ screenshotDir: dir });
    try {
      await r.call("browser.open", { url: page("/form") });
      await r.call("browser.screenshot");
      expect(readdirSync(dir)).toHaveLength(1);
    } finally {
      await r.session.close();
    }
    const escape = rig({ screenshotDir: "../outside" });
    try {
      await escape.call("browser.open", { url: page("/form") });
      await expect(escape.call("browser.screenshot")).rejects.toThrow(/inside the workspace/u);
    } finally {
      await escape.session.close();
    }
  }, 30000);
  it("freezes tabs on request and wakes them on the next call", async () => {
    const r = rig();
    try {
      await r.call("browser.open", { url: page("/form") });
      await r.session.freeze();
      expect(sent("Page.setWebLifecycleState").map((entry) => entry.params)).toEqual([
        { state: "frozen" },
      ]);
      await r.call("browser.read");
      expect(sent("Page.setWebLifecycleState").at(-1)?.params).toEqual({ state: "active" });
    } finally {
      await r.session.close();
    }
  }, 30000);
  it("/browser toggles visible and headless, and rejects other words", async () => {
    const r = rig();
    try {
      const consumer = new BrowserConsumer(
        "i",
        (async () => ({})) as never,
        configuration({}),
        r.session,
        workspace,
      );
      expect(await consumer.command("visible")).toMatchObject({
        message: expect.stringContaining("visible"),
      });
      expect(r.session.visible).toBe(true);
      await consumer.command("");
      expect(r.session.visible).toBe(false);
      await expect(consumer.command("sideways")).rejects.toThrow(/Use \/browser/u);
    } finally {
      await r.session.close();
    }
  });
});
