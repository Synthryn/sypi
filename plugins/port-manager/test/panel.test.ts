import { describe, expect, it } from "vitest";
import { app, linux, macos } from "./helpers.ts";

const NODE = "tcp:50653:3853";
const ADB_UDP = "udp:49412:5835";
const sent = (signals: [number, string | number][]) => signals.filter(([, signal]) => signal !== 0);

describe("/ports", () => {
  it("shows the counts, then the workspace's port first with a mark, then the rest by port", async () => {
    const machine = app(macos, { cellWidth: 100 });
    await machine.command();
    const badges = machine.of("badges")[0];
    expect(badges?.items.map((item) => item.label)).toEqual([
      "8 listening",
      "1 from this workspace",
      "lsof",
    ]);
    const rows = machine.table()?.rows ?? [];
    expect(rows.map((row) => row[0])).toEqual([
      "● 50653",
      "5037",
      "5353",
      "8787",
      "49412",
      "60284",
      "63205",
      "63206",
    ]);
    expect(rows[0]).toEqual([
      "● 50653",
      "tcp",
      "127.0.0.1",
      "3853",
      "node",
      "dev",
      "2026-11-28 06:43",
      "/usr/local/bin/node /work/app/node_modules/.bin/vite --port 50653",
    ]);
    expect(machine.fallback()).toBe("8 listening ports, 1 from this workspace.");
  });

  it("draws aligned text where the client has no table or badges", async () => {
    const machine = app(macos, null, { drawn: { badges: false, table: false } });
    await machine.command();
    expect(machine.of("table")).toEqual([]);
    expect(machine.texts().join("\n")).toContain("● 50653  tcp");
    expect(machine.texts()[0]).toBe("8 listening · 1 from this workspace · lsof");
  });

  it("filters with the words after the command, and with typed text", async () => {
    const machine = app(macos);
    await machine.command("rapportd");
    expect(machine.table()?.rows.map((row) => row[0])).toEqual(["63205", "63206"]);
    await machine.type("  node ");
    expect(machine.table()?.rows.map((row) => row[0])).toEqual(["● 50653"]);
    await machine.type("nothing like this");
    expect(machine.texts()).toContain("Nothing is listening.");
  });

  it("says in the panel what is missing when no listing command exists", async () => {
    const machine = app({ ...macos, programs: [] });
    await machine.command();
    expect(machine.texts()[0]).toContain("lsof was not found");
    expect(machine.buttons()).toEqual(["refresh"]);
  });

  it("answers a turned-off plugin in the panel", async () => {
    const machine = app(macos, { enabled: false });
    await machine.press("refresh");
    expect(machine.texts()).toContain("port-manager is turned off in its settings.");
    expect(machine.ran).toEqual([]);
  });
});

const first = async (config: unknown, machine = macos) => {
  const view = app(machine, config);
  await view.command();
  return view;
};

describe("settings change what the panel draws", () => {
  it("workspaceMark", async () => {
    expect((await first({ workspaceMark: "★" })).table()?.rows[0]?.[0]).toBe("★ 50653");
    expect((await first({ workspaceMark: "" })).table()?.rows[0]?.[0]).toBe("50653");
  });

  it("onlyWorkspace, and the button that flips it for the session", async () => {
    const view = await first({ onlyWorkspace: true });
    expect(view.table()?.rows.map((row) => row[0])).toEqual(["● 50653"]);
    expect(view.buttons()).toContain("scope");
    await view.press("scope");
    expect(view.table()?.rows).toHaveLength(8);
  });

  it("workspaceFirst", async () => {
    expect((await first({ workspaceFirst: false })).table()?.rows[0]?.[0]).toBe("5037");
  });

  it("rowsShown pages the list, and Next and Previous move through it", async () => {
    const view = await first({ rowsShown: 3 });
    expect(view.table()?.rows).toHaveLength(3);
    expect(view.buttons()).toEqual(expect.arrayContaining(["next", "scope", "refresh"]));
    expect(view.buttons()).not.toContain("prev");
    await view.press("next");
    expect(view.table()?.rows.map((row) => row[0])).toEqual(["8787", "49412", "60284"]);
    await view.press("next");
    await view.press("next");
    expect(view.buttons()).not.toContain("next");
    await view.press("prev");
    expect(view.table()?.rows.map((row) => row[0])).toEqual(["8787", "49412", "60284"]);
  });

  it("started shows how long ago a process started", async () => {
    expect((await first({ started: "age" }, linux("ss"))).table()?.rows[0]?.[6]).toBe("2h 0m");
    expect((await first({}, linux("ss"))).table()?.rows[0]?.[6]).toBe("2026-11-27 09:15");
  });

  it("cellWidth cuts long cells", async () => {
    expect((await first({ cellWidth: 20 })).table()?.rows[0]?.[7]).toBe("/usr/local/bin/node…");
  });

  it("showUdp leaves UDP out of the lookup and the panel", async () => {
    const view = await first({ showUdp: false });
    expect(view.ran.some((line) => line.includes("-iUDP"))).toBe(false);
  });

  it("labels and the empty text", async () => {
    const view = await first({
      refreshLabel: "Reload",
      workspaceLabel: "Mine",
      emptyText: "Quiet.",
    });
    expect(view.of("button").find((b) => b.nodeId === "refresh")?.label).toBe("Reload");
    expect(view.of("button").find((b) => b.nodeId === "scope")?.label).toBe("Mine");
    await view.type("zzz");
    expect(view.texts()).toContain("Quiet.");
  });
});

describe("a chosen port", () => {
  it("shows its folder and command, and offers Open, Copy URL, Stop and Force kill", async () => {
    const machine = app(macos);
    await machine.command();
    expect(machine.buttons()).not.toContain("stop");
    await machine.pick(NODE);
    expect(machine.texts().find((text) => text.startsWith("node (pid 3853)"))).toBe(
      [
        "node (pid 3853) on port 50653",
        "user dev",
        "in /work/app",
        "/usr/local/bin/node /work/app/node_modules/.bin/vite --port 50653",
      ].join("\n"),
    );
    expect(machine.buttons()).toEqual(
      expect.arrayContaining(["open", "client:copy:http://localhost:50653", "stop", "force"]),
    );
    expect(machine.of("choice")[0]?.selectedId).toBe(NODE);
  });

  it("urlScheme, urlHost and copyLabel make the URL and its button", async () => {
    const machine = app(macos, {
      urlScheme: "https",
      urlHost: "127.0.0.1",
      copyLabel: "Copy link",
    });
    await machine.command();
    await machine.pick(NODE);
    const copy = machine.of("button").find((b) => b.nodeId.startsWith("client:copy:"));
    expect(copy).toMatchObject({
      nodeId: "client:copy:https://127.0.0.1:50653",
      label: "Copy link",
    });
  });

  it("a UDP port has no URL to open or copy", async () => {
    const machine = app(macos);
    await machine.command();
    await machine.pick(ADB_UDP);
    expect(machine.buttons()).not.toContain("open");
    expect(machine.buttons().some((id) => id.startsWith("client:copy:"))).toBe(false);
    expect(machine.buttons()).toContain("stop");
  });

  it("a port whose owner is hidden can only be looked at", async () => {
    const machine = app(linux("ss"));
    await machine.command();
    await machine.pick("tcp:22:0");
    expect(machine.buttons()).toContain("open");
    expect(machine.buttons()).not.toContain("stop");
    expect((await machine.press("stop")).status).toContain("not visible");
  });

  it("Open starts the system opener with the URL, or the openCommand setting", async () => {
    const mac = app(macos);
    await mac.command();
    await mac.pick(NODE);
    await mac.press("open");
    expect(mac.launched).toEqual([["open", "http://localhost:50653"]]);
    expect(mac.texts()).toContain("Opened http://localhost:50653.");

    const custom = app(macos, { openCommand: "/opt/browser/go" });
    await custom.command();
    await custom.pick(NODE);
    await custom.press("open");
    expect(custom.launched).toEqual([["/opt/browser/go", "http://localhost:50653"]]);

    const other = app(linux("ss"));
    await other.command();
    await other.pick("tcp:3000:4242");
    await other.press("open");
    expect(other.launched).toEqual([["xdg-open", "http://localhost:3000"]]);
  });
});

describe("stopping from the panel", () => {
  const chosen = async (config: unknown = null) => {
    const machine = app(macos, config);
    await machine.command();
    await machine.pick(NODE);
    return machine;
  };

  it("waits for Confirm, then sends SIGTERM and reports it", async () => {
    const machine = await chosen();
    await machine.press("stop");
    expect(sent(machine.signals)).toEqual([]);
    expect(machine.texts()).toContain("Stop node (pid 3853) on port 50653? SIGTERM.");
    expect(machine.buttons()).toEqual(expect.arrayContaining(["confirm", "cancel"]));
    await machine.press("confirm");
    expect(sent(machine.signals)).toEqual([[3853, "SIGTERM"]]);
    expect(machine.texts()).toContain("node (pid 3853) on port 50653 stopped with SIGTERM.");
    expect(machine.table()?.rows.map((row) => row[0])).not.toContain("● 50653");
  });

  it("Cancel stops nothing", async () => {
    const machine = await chosen();
    await machine.press("stop");
    await machine.press("cancel");
    expect(sent(machine.signals)).toEqual([]);
    expect(machine.buttons()).not.toContain("confirm");
  });

  it("Force kill asks for SIGKILL", async () => {
    const machine = await chosen();
    await machine.press("force");
    expect(machine.texts()).toContain("Stop node (pid 3853) on port 50653? SIGKILL at once.");
    await machine.press("confirm");
    expect(sent(machine.signals)).toEqual([[3853, "SIGKILL"]]);
  });

  it("confirmPanelActions off stops at the press", async () => {
    const machine = await chosen({ confirmPanelActions: false });
    await machine.press("stop");
    expect(sent(machine.signals)).toEqual([[3853, "SIGTERM"]]);
    expect(machine.buttons()).not.toContain("confirm");
  });

  it("escalateToKill and killGraceSeconds show in what Confirm says", async () => {
    const machine = await chosen({ escalateToKill: true, killGraceSeconds: 7 });
    await machine.press("stop");
    expect(machine.texts()).toContain(
      "Stop node (pid 3853) on port 50653? SIGTERM, then SIGKILL after 7 s if it keeps running.",
    );
  });

  it("does not signal a process that left before Confirm (a pid may be reused)", async () => {
    const machine = await chosen();
    await machine.press("stop");
    machine.gone.add(3853);
    await machine.press("confirm");
    expect(sent(machine.signals)).toEqual([]);
    expect(machine.texts()).toContain("That process is gone: nothing was stopped.");
  });

  it("choosing another row drops a stop that waits", async () => {
    const machine = await chosen();
    await machine.press("stop");
    await machine.pick(ADB_UDP);
    expect(machine.buttons()).not.toContain("confirm");
  });

  it("a press that is not a press is not run", async () => {
    const machine = await chosen();
    const refused = await machine.action("stop", { kind: "input", text: "x" });
    expect(refused.status).toContain("Not changed");
    expect(sent(machine.signals)).toEqual([]);
  });
});
