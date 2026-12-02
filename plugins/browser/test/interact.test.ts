import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BrowserConsumer, configuration } from "../src/consumer.ts";
import { detectEngine } from "../src/engine.ts";
import { BrowserSession } from "../src/session.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-engine.mjs", import.meta.url));
const PAGES: Record<string, string> = {
  "/form": `<title>Form</title><form action="/result"><label for=q>Your name</label><input id=q name=q>
    <select name=c><option value=a>Alpha</option><option value=b>Beta</option></select>
    <button>Send</button></form><div id=late></div>
    <script>setTimeout(()=>{document.getElementById("late").textContent="Loaded later"},400)</script>`,
  "/result": `<title>Result</title><p id=out></p><script>
    const p=new URLSearchParams(location.search);document.getElementById("out").textContent="You sent: "+p.get("q")+" / "+p.get("c")</script>`,
};

interface Rig {
  consumer: BrowserConsumer;
  session: BrowserSession;
  asked: string[];
  /** Approvals the person was actually asked for (the host remembers a session grant itself). */
  prompts: string[];
  denied: Set<string>;
  host: string;
}
const rig = (
  executable: string,
  host: string,
  grant: "once" | "session" = "session",
  settings: object = {},
): Rig => {
  const asked: string[] = [];
  const prompts: string[] = [];
  const remembered = new Set<string>();
  const denied = new Set<string>();
  let last = "";
  const request = (async (method: string, params: { effect?: { url: string } }) => {
    if (method === "host.effect.admit") {
      last = params.effect?.url ?? "";
      asked.push(last);
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    const origin = new URL(last).host;
    if (!remembered.has(origin)) {
      prompts.push(last);
      if (denied.has(last)) return { status: "refused", effects: "none" };
      if (grant === "session") remembered.add(origin);
    }
    return { status: "completed", effects: "none" };
  }) as unknown as ConstructorParameters<typeof BrowserConsumer>[1];
  const session = new BrowserSession(15000);
  const config = configuration({
    engine: { executable },
    navigationTimeoutMs: 15000,
    ...settings,
    destinations: { [host]: { destinationId: "docs", destinationRevision: "r1" } },
  });
  return {
    consumer: new BrowserConsumer("i", request, config, session, undefined),
    session,
    asked,
    prompts,
    denied,
    host,
  };
};

let root = "";
let host = "";
const hits: string[] = [];
const other = createServer((req, res) => {
  hits.push(req.url ?? "");
  res.end("<p>other</p>");
});
const server = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  res.setHeader("content-type", "text/html");
  if (path === "/pop") {
    const away = `http://localhost:${(other.address() as { port: number }).port}/away`;
    res.end(
      `<a target=_blank href="${away}">Link</a><button onclick="window.open('${away}')">Open</button>`,
    );
    return;
  }
  res.end(PAGES[path] ?? "<p>none</p>");
});
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "sypi-browser-act-"));
  other.listen(0, "127.0.0.1");
  await once(other, "listening");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  host = `127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  other.closeAllConnections();
  server.close();
  other.close();
  rmSync(root, { recursive: true, force: true });
});

describe("with a fake DevTools engine", () => {
  const launcher = () => {
    const log = join(root, "act.log");
    const file = join(root, "fake-chrome");
    writeFileSync(
      file,
      `#!/bin/sh\nexport FAKE_ENGINE_LOG='${log}'\nexec '${process.execPath}' '${FIXTURE}' "$@"\n`,
    );
    chmodSync(file, 0o755);
    return {
      file,
      commands: () =>
        existsSync(log)
          ? readFileSync(log, "utf8")
              .trim()
              .split("\n")
              .map((l) => JSON.parse(l) as { method: string; params?: Record<string, unknown> })
          : [],
    };
  };
  it("package settings choose a visible window, the tab limit and the screenshot quality", async () => {
    const { file, commands } = launcher();
    const url = `http://${host}/form`;
    const r = rig(file, host, "session", { headless: false, maxTabs: 2, screenshotQuality: 40 });
    try {
      await r.consumer.invoke("o", "browser.open", { url });
      expect(commands().find((c) => c.method === "launch")).toMatchObject({
        args: expect.not.arrayContaining(["--headless=new"]),
      });
      await r.consumer.invoke("o", "browser.open", { url, newTab: true });
      await expect(r.consumer.invoke("o", "browser.open", { url, newTab: true })).rejects.toThrow(
        /At most 2 tabs/u,
      );
      await r.consumer.invoke("o", "browser.screenshot", {});
      const shots = commands().filter((c) => c.method === "Page.captureScreenshot");
      expect(shots.map((c) => c.params?.["quality"])).toEqual([40]);
    } finally {
      await r.session.close();
    }
    const headless = rig(file, host);
    try {
      await headless.consumer.invoke("o", "browser.open", { url });
      expect(
        commands()
          .filter((c) => c.method === "launch")
          .at(-1),
      ).toMatchObject({
        args: expect.arrayContaining(["--headless=new"]),
      });
    } finally {
      await headless.session.close();
    }
  });

  it("closes an idle engine and stops waiting once a call is running", async () => {
    const { file } = launcher();
    const r = rig(file, host);
    try {
      await r.consumer.invoke("o", "browser.open", { url: `http://${host}/form` });
      r.session.idleAfter(0.01);
      r.session.idleAfter(0);
      await new Promise((done) => setTimeout(done, 900));
      expect(r.session.running).toBe(true);
      r.session.idleAfter(0.01);
      await new Promise((done) => setTimeout(done, 900));
      expect(r.session.running).toBe(false);
    } finally {
      await r.session.close();
    }
  });

  it("asks per origin before acting, refuses on denial, keeps tab handles and caps eval", async () => {
    const { file, commands } = launcher();
    const r = rig(file, host);
    const url = `http://${host}/form`;
    try {
      const opened = (await r.consumer.invoke("o", "browser.open", { url })) as { tab: string };
      expect(opened.tab).toBe("t1");
      const input = (calls: string) => commands().filter((c) => c.method === calls);

      r.denied.add(url);
      // Open was allowed for the session, which the host remembers: acting prompts nothing more.
      const clicked = await r.consumer.invoke("o", "browser.click", { text: "Go" });
      expect(clicked).toMatchObject({ note: expect.stringContaining("Clicked <button> Go"), url });
      expect(input("Input.dispatchMouseEvent").map((c) => c.params?.["type"])).toEqual([
        "mouseMoved",
        "mousePressed",
        "mouseReleased",
      ]);
      expect(r.prompts).toEqual([url]);
      r.denied.delete(url);

      // Scroll changes no state: no approval.
      const before = r.asked.length;
      await r.consumer.invoke("o", "browser.scroll", { to: "bottom" });
      expect(r.asked).toHaveLength(before);

      // Tabs: open a second, list, switch, close.
      const second = (await r.consumer.invoke("o", "browser.open", { url, newTab: true })) as {
        tab: string;
      };
      expect(second.tab).toBe("t2");
      const listed = (await r.consumer.invoke("o", "browser.tabs", { action: "list" })) as {
        tabs: { tab: string; active: boolean }[];
        active: string;
      };
      expect(listed.tabs.map((t) => t.tab)).toEqual(["t1", "t2"]);
      expect(listed.active).toBe("t2");
      expect(
        await r.consumer.invoke("o", "browser.tabs", { action: "switch", tab: "t1" }),
      ).toMatchObject({ active: "t1" });
      expect(
        await r.consumer.invoke("o", "browser.tabs", { action: "close", tab: "t1" }),
      ).toMatchObject({ active: "t2", tabs: [{ tab: "t2" }] });
      await expect(
        r.consumer.invoke("o", "browser.tabs", { action: "close", tab: "t1" }),
      ).rejects.toThrow(/No tab t1/u);
      expect(input("Target.closeTarget")).toHaveLength(1);

      // Eval: engine-enforced read-only, size cap, non-JSON values refused.
      const big = (await r.consumer.invoke("o", "browser.eval", { expression: "'BIG'" })) as {
        json: string;
        truncated: boolean;
      };
      expect(big.truncated).toBe(true);
      expect(big.json.length).toBe(6000);
      expect(input("Runtime.evaluate").some((c) => c.params?.["throwOnSideEffect"] === true)).toBe(
        true,
      );
      await expect(r.consumer.invoke("o", "browser.eval", { expression: "BAD" })).rejects.toThrow(
        /JSON/u,
      );
      await expect(
        r.consumer.invoke("o", "browser.eval", { expression: "x".repeat(5000) }),
      ).rejects.toThrow(/Invalid expression/u);

      // Bad input is refused before any engine or approval work.
      const asked = r.asked.length;
      for (const [tool, args] of [
        ["browser.click", {}],
        ["browser.click", { text: "a", selector: "b" }],
        ["browser.type", { text: "a" }],
        ["browser.select", { text: "a", value: "x", label: "y" }],
        ["browser.scroll", { to: "middle" }],
        ["browser.wait", { networkIdle: true, text: "a" }],
        ["browser.tabs", { action: "switch" }],
      ] as const)
        await expect(r.consumer.invoke("o", tool, args)).rejects.toThrow(/Invalid|Give exactly/u);
      expect(r.asked).toHaveLength(asked);
    } finally {
      await r.session.close();
    }
  }, 30000);
});

describe("with a fake DevTools engine: consent scope", () => {
  const rigFor = (grant: "once" | "session") => {
    const file = join(root, "fake-scope");
    const log = join(root, "scope.log");
    rmSync(log, { force: true });
    writeFileSync(
      file,
      `#!/bin/sh\nexport FAKE_ENGINE_LOG='${log}'\nexec '${process.execPath}' '${FIXTURE}' "$@"\n`,
    );
    chmodSync(file, 0o755);
    const clicks = () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .filter(
              (l) => (JSON.parse(l) as { method: string }).method === "Input.dispatchMouseEvent",
            ).length
        : 0;
    return { r: rig(file, host, grant), clicks };
  };
  const url = () => `http://${host}/form`;
  it("asks again for each action after an allow-once open", async () => {
    const { r, clicks } = rigFor("once");
    try {
      await r.consumer.invoke("o", "browser.open", { url: url() });
      await r.consumer.invoke("o", "browser.click", { text: "Go" });
      await r.consumer.invoke("o", "browser.click", { text: "Go" });
      expect(r.prompts).toEqual([url(), url(), url()]);
      expect(clicks()).toBe(6);
      r.denied.add(url());
      const before = clicks();
      await expect(r.consumer.invoke("o", "browser.click", { text: "Go" })).rejects.toThrow(
        /refused/u,
      );
      expect(clicks()).toBe(before);
    } finally {
      await r.session.close();
    }
  }, 30000);
  it("does not ask again after an allow-for-session open", async () => {
    const { r, clicks } = rigFor("session");
    try {
      await r.consumer.invoke("o", "browser.open", { url: url() });
      await r.consumer.invoke("o", "browser.click", { text: "Go" });
      await r.consumer.invoke("o", "browser.click", { text: "Go" });
      expect(r.prompts).toEqual([url()]);
      expect(clicks()).toBe(6);
    } finally {
      await r.session.close();
    }
  }, 30000);
});

describe("with a fake DevTools engine: hostile pages", () => {
  const launch = () => {
    const log = join(root, "hostile.log");
    rmSync(log, { force: true });
    const file = join(root, "fake-hostile");
    writeFileSync(
      file,
      `#!/bin/sh\nexport FAKE_ENGINE_LOG='${log}'\nexec '${process.execPath}' '${FIXTURE}' "$@"\n`,
    );
    chmodSync(file, 0o755);
    return () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map(
          (l) =>
            JSON.parse(l) as {
              method: string;
              params?: Record<string, unknown>;
              sessionId?: string;
            },
        );
  };
  it("closes a pop-up before it loads and reports it", async () => {
    const commands = launch();
    const r = rig(join(root, "fake-hostile"), host);
    try {
      await r.consumer.invoke("o", "browser.open", { url: `http://${host}/popup` });
      const clicked = (await r.consumer.invoke("o", "browser.click", { text: "Go" })) as {
        note: string;
      };
      expect(clicked.note).toMatch(/Blocked 1 pop-up window/u);
      const sent = commands();
      // Its own page is resumed; the pop-up has every request held, is resumed, then closed.
      expect(
        sent
          .filter((c) => c.sessionId === "SP" || c.params?.["targetId"] === "TP")
          .map((c) => c.method),
      ).toEqual(["Fetch.enable", "Runtime.runIfWaitingForDebugger", "Target.closeTarget"]);
      expect(sent.filter((c) => c.method === "Target.closeTarget")).toHaveLength(1);
      expect(sent.find((c) => c.sessionId === "A1")?.method).toBe(
        "Runtime.runIfWaitingForDebugger",
      );
      expect(sent.find((c) => c.method === "Target.setAutoAttach")?.params).toEqual({
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
      });
      // Reported once.
      const again = (await r.consumer.invoke("o", "browser.scroll", { to: "bottom" })) as {
        note: string;
      };
      expect(again.note).not.toMatch(/pop-up/u);
    } finally {
      await r.session.close();
    }
  }, 30000);
  it("asks about the page's current host, not the one it was opened on", async () => {
    const commands = launch();
    const r = rig(join(root, "fake-hostile"), host);
    try {
      await r.consumer.invoke("o", "browser.open", { url: `http://${host}/drift` });
      await r.consumer.invoke("o", "browser.click", { text: "Go" });
      const mouse = () => commands().filter((c) => c.method === "Input.dispatchMouseEvent").length;
      const before = mouse();
      // The page moved itself to localhost, which is not configured: nothing is clicked.
      await expect(r.consumer.invoke("o", "browser.click", { text: "Go" })).rejects.toThrow(
        /localhost.*not configured/u,
      );
      expect(mouse()).toBe(before);
    } finally {
      await r.session.close();
    }
  }, 30000);
});

const engine = detectEngine(undefined, process.env["PATH"]);
describe.skipIf(!engine)("with a locally installed browser", () => {
  it("fills a form, submits it, reads the result and waits for late content", async () => {
    const r = rig(engine?.executable ?? "", host);
    try {
      await r.consumer.invoke("o", "browser.open", { url: `http://${host}/form` });
      await r.consumer.invoke("o", "browser.wait", { text: "Loaded later" });
      await r.consumer.invoke("o", "browser.type", { text: "Your name", value: "Ada" });
      await r.consumer.invoke("o", "browser.select", { selector: "select[name=c]", label: "Beta" });
      const sent = await r.consumer.invoke("o", "browser.click", { text: "Send" });
      expect(sent).toMatchObject({ title: "Result", url: `http://${host}/result?q=Ada&c=b` });
      const read = (await r.consumer.invoke("o", "browser.read", {})) as { text: string };
      expect(read.text).toContain("You sent: Ada / b");
      expect(
        await r.consumer.invoke("o", "browser.eval", { expression: "document.title" }),
      ).toMatchObject({ json: '"Result"', valueType: "string" });
      await expect(
        r.consumer.invoke("o", "browser.eval", { expression: "document.title = 'x'" }),
      ).rejects.toThrow(/Expression failed/u);
      const shot = await r.consumer.invoke("o", "browser.click", {
        selector: "#out",
        screenshot: true,
      });
      expect(shot).toMatchObject({ type: "image", mimeType: "image/jpeg" });
      await expect(
        r.consumer.invoke("o", "browser.wait", { text: "never appears", timeoutMs: 300 }),
      ).rejects.toThrow(/Timed out/u);
      expect(
        await r.consumer.invoke("o", "browser.wait", { networkIdle: true, timeoutMs: 5000 }),
      ).toMatchObject({ note: "The network is idle" });
    } finally {
      await r.session.close();
    }
  }, 60000);
  it("never loads a new window opened by a click", async () => {
    const r = rig(engine?.executable ?? "", host);
    try {
      await r.consumer.invoke("o", "browser.open", { url: `http://${host}/pop` });
      const notes: string[] = [];
      for (const text of ["Link", "Open"]) {
        const result = (await r.consumer.invoke("o", "browser.click", { text })) as {
          note: string;
        };
        notes.push(result.note);
      }
      // The block is reported on a later call than the click that caused it; scroll until it is.
      await vi.waitFor(
        async () => {
          const last = (await r.consumer.invoke("o", "browser.scroll", { to: "bottom" })) as {
            note: string;
          };
          expect([...notes, last.note].join(" ").match(/Blocked 1 pop-up window/gu)).toHaveLength(
            2,
          );
          notes.push(last.note);
        },
        { timeout: 5000 },
      );
      expect(notes.join(" ").match(/Blocked 1 pop-up window/gu)).toHaveLength(2);
      expect(hits).toEqual([]);
      expect(r.session.list()).toHaveLength(1);
    } finally {
      await r.session.close();
    }
  }, 60000);
});
