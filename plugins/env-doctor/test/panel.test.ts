import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const FILES = {
  ".nvmrc": "20.11.1\n",
  "package.json": JSON.stringify({ packageManager: "pnpm@9.1.0" }),
  ".python-version": "3.12\n",
};
const MACHINE = { programs: { node: "v18.19.0", python3: "Python 3.12.4" }, managers: ["mise"] };

describe("the /doctor panel", () => {
  it("draws a status badge per kind and a table of the problems", async () => {
    const view = app(project(FILES), MACHINE);
    await view.command();
    expect(JSON.stringify(view.panel())).toContain("1 ok");
    expect(JSON.stringify(view.panel())).toContain("1 mismatch");
    expect(JSON.stringify(view.panel())).toContain("1 missing");
    expect(view.tables()[0]?.rows).toEqual([
      ["node", "20.11.1", "18.19.0", "mismatch", ".nvmrc"],
      ["pnpm", "9.1.0", "-", "missing", "package.json packageManager"],
    ]);
  });

  it("offers a copy button per install command and an ask-the-agent button", async () => {
    const view = app(project(FILES), MACHINE);
    await view.command();
    const ids = view.buttons().map((node) => node.nodeId);
    expect(ids).toContain("client:copy:mise use node@20.11.1");
    expect(ids).toContain("client:copy:brew install node@20");
    expect(ids).toContain("client:insert:payload:fix");
    const prompt = view.texts().find((text) => text.includes("Please fix it"));
    expect(prompt).toContain(
      "- node (.nvmrc): Wants 20.11.1 (.nvmrc), found 18.19.0. Suggested: mise use node@20.11.1",
    );
    expect(prompt).toContain("- pnpm (package.json packageManager): pnpm is not installed");
    expect(prompt).not.toContain("python");
  });

  it("Every check shows the passing rows too", async () => {
    const view = app(project(FILES), MACHINE);
    await view.command();
    await view.pick("view", "all");
    expect(view.tables()[0]?.rows.map((row) => row[0])).toEqual(["node", "pnpm", "python"]);
  });

  it("everything fine: no problem groups and no ask button", async () => {
    const view = app(project({ ".nvmrc": "20\n" }), { programs: { node: "v20.1.0" } });
    await view.command();
    expect(view.texts()).toContain("Everything the project asks for is installed.");
    expect(view.buttons().map((node) => node.nodeId)).toEqual(["refresh"]);
  });

  it("says so when the folder asks for nothing", async () => {
    const view = app(project({ "readme.md": "hi" }), { programs: {} });
    await view.command();
    expect(view.texts()[0]).toMatch(/Nothing to check/u);
  });

  it("Recheck looks again at once; the result is otherwise reused", async () => {
    const root = project({ ".nvmrc": "20\n" });
    const view = app(root, { programs: { node: "v20.1.0" } });
    await view.command();
    const before = view.calls.length;
    await view.pick("view", "all");
    expect(view.calls.length).toBe(before);
    await view.press("refresh");
    expect(view.calls.length).toBeGreaterThan(before);
  });

  it("refuses an argument and a turned-off package", async () => {
    const view = app(project(FILES), MACHINE);
    await expect(view.command("node")).rejects.toThrow(/Use \/doctor/u);
    const off = app(project(FILES), MACHINE, { enabled: false });
    await expect(off.command()).rejects.toThrow(/turned off/u);
    await expect(off.check()).rejects.toThrow(/turned off/u);
  });
});

describe("settings change the panel", () => {
  it("labels, the manager whose commands come first, the platform and how many hints", async () => {
    const view = app(
      project({ ".nvmrc": "20.11.1" }),
      { programs: {}, managers: ["mise", "nvm"] },
      {
        copyLabel: "Clip",
        askLabel: "Fix it for me",
        rescanLabel: "Again",
        manager: "nvm",
        hintsShown: 2,
        platform: "linux",
      },
    );
    await view.command();
    expect(view.buttons().map((node) => [node.nodeId, node.label])).toEqual([
      ["client:copy:nvm install 20.11.1", "Clip (nvm)"],
      ["client:copy:mise use node@20.11.1", "Clip (mise)"],
      ["client:insert:payload:fix", "Fix it for me"],
      ["refresh", "Again"],
    ]);
  });

  it("the platform picks the system package manager", async () => {
    const linux = app(project({ ".nvmrc": "20" }), { programs: {} }, { platform: "linux" });
    await linux.command();
    expect(linux.buttons()[0]?.nodeId).toBe("client:copy:sudo apt install nodejs npm");
    const windows = app(project({ ".nvmrc": "20" }), { programs: {} }, { platform: "windows" });
    await windows.command();
    expect(windows.buttons()[0]?.nodeId).toBe("client:copy:winget install OpenJS.NodeJS.LTS");
  });

  it("askIntro leads the prompt; rowsShown and problemsShown cap the lists", async () => {
    const files = { ".nvmrc": "20", ".python-version": "3.12", "go.mod": "go 1.22\n" };
    const view = app(
      project(files),
      { programs: {} },
      { askIntro: "Hello agent.", rowsShown: 3, problemsShown: 1 },
    );
    await view.command();
    expect(view.tables()[0]?.rows).toHaveLength(3);
    expect(view.texts().some((text) => text.startsWith("Hello agent."))).toBe(true);
    expect(view.texts()).toContain("2 more problems: raise problemsShown.");
  });

  it("a changed setting shows at once, without waiting for the check to expire", async () => {
    const view = app(project({ ".nvmrc": "20" }), { programs: {} });
    await view.command();
    expect(view.tables()).toHaveLength(1);
    view.nextConfig({ skip: ["node"] });
    await view.press("refresh");
    expect(view.tables()).toHaveLength(0);
  });
});

describe("check on the first message", () => {
  it("is off by default", async () => {
    const view = app(project(FILES), MACHINE);
    expect(await view.firstMessage()).toEqual({ status: "unchanged" });
    expect(view.calls).toEqual([]);
    expect(view.notices()).toEqual([]);
  });

  it("warns once per session when something is off, with the configured text", async () => {
    const view = app(project(FILES), MACHINE, {
      checkOnStart: true,
      startNotice: "{count} to fix!",
    });
    await view.firstMessage();
    await view.firstMessage();
    expect(view.notices()).toMatchObject([{ severity: "warning", text: "2 to fix!" }]);
    await view.firstMessage("other");
    expect(view.notices()).toHaveLength(2);
  });

  it("stays quiet when everything fits", async () => {
    const view = app(
      project({ ".nvmrc": "20" }),
      { programs: { node: "v20.0.0" } },
      { checkOnStart: true },
    );
    await view.firstMessage();
    expect(view.notices()).toEqual([]);
  });
});

describe("doctor.check", () => {
  it("summary lists every check, issues only the problems, hints the commands", async () => {
    const view = app(project(FILES), MACHINE);
    const all = await view.check();
    expect(all.rows.map((row) => row.slice(0, 4))).toEqual([
      ["node", "20.11.1", "18.19.0", "mismatch"],
      ["pnpm", "9.1.0", "-", "missing"],
      ["python", "3.12", "3.12.4", "ok"],
    ]);
    expect(all.summary).toBe("3 checks, 2 problems.");
    const issues = await view.check({ kind: "issues", limit: 1 });
    expect(issues.rows).toHaveLength(1);
    expect(issues.truncated).toBe(true);
    const hints = await view.check({ kind: "hints", tool: "node" });
    expect(hints.rows[0]).toEqual(["node", "mismatch", "mise", "mise use node@20.11.1"]);
    expect(hints.summary).toMatch(/none was run/u);
  });

  it("toolRows caps the rows and bad input is refused", async () => {
    const view = app(project(FILES), MACHINE, { toolRows: 5 });
    expect((await view.check({ limit: 100 })).rows).toHaveLength(3);
    await expect(view.check({ kind: "all" })).rejects.toThrow(/kind must be/u);
    await expect(view.check({ nope: 1 })).rejects.toThrow(/Invalid input/u);
  });
});
