import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { setSandbox, systemHost } from "../../../../packages/runtime/src/commands/sandbox.ts";
import { createCommandBackend } from "../../../../packages/runtime/src/plugins/backends/command.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";

const sandboxTool = systemHost.tool(systemHost.platform === "darwin" ? "sandbox-exec" : "bwrap");
const boxes: string[] = [];
afterEach(() => {
  setSandbox("off");
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
});

function folders(base: string) {
  const root = realpathSync(mkdtempSync(join(base, ".sypi-command-folder-")));
  boxes.push(root);
  const at = (...parts: string[]) => {
    const path = join(root, ...parts);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const workspace = at("workspace");
  const own = at("data", "bench", "tree");
  const other = at("data", "other", "tree");
  const backend = createCommandBackend(workspace, ({ id }) => join(root, "data", id));
  const context = {
    occurrence: { instance: { package: { origin: "local:sypi-bench", id: "bench" } } },
    assertCurrent() {},
  } as unknown as EffectBackendContext;
  const prepare = async (cwd: string, argv: readonly string[] = ["true"]) => {
    const ready = await backend.prepare({ kind: "command.prepare", argv, cwd }, context);
    return (await ready.dispatch()) as {
      executable: string;
      argv: string[];
    };
  };
  return { root, workspace, own, other, prepare };
}

it("accepts a folder of the package's own data, and no other package's or a link out of it", async () => {
  const { root, own, other, prepare } = folders(tmpdir());
  expect(await prepare(own)).toEqual({ executable: "true", argv: [] });
  await expect(prepare(other)).rejects.toThrow("outside-workspace");
  await expect(prepare(join(root, "data", "bench"))).rejects.toThrow("outside-workspace");
  symlinkSync(other, join(own, "link"));
  await expect(prepare(join(own, "link"))).rejects.toThrow("outside-workspace");
});

it.runIf(sandboxTool)(
  "wraps a command unless the process of the host that asks is already in the sandbox",
  async () => {
    const { workspace } = folders(tmpdir());
    const backend = createCommandBackend(workspace, undefined, (id) => id === "held");
    setSandbox("workspace");
    const prepare = async (instanceId: string) => {
      const context = {
        occurrence: { instance: { instanceId, package: { origin: "o", id: "p", digest: "d" } } },
        assertCurrent() {},
      } as unknown as EffectBackendContext;
      const effect = { kind: "command.prepare" as const, argv: ["true"], cwd: workspace };
      return (await backend.prepare(effect, context)).dispatch();
    };
    expect(await prepare("held")).toEqual({ executable: "true", argv: [] });
    expect(await prepare("free")).toMatchObject({ executable: sandboxTool });
  },
);

it.runIf(sandboxTool)(
  "a sandboxed command there writes to its own folder, not to the home folder or the workspace",
  async () => {
    // Not the temp folder: a sandboxed command may always write there.
    const { workspace, own, prepare } = folders(homedir());
    setSandbox("workspace");
    const outside = join(homedir(), `.sypi-command-folder-${process.pid}`);
    const script = `touch inside; touch ${JSON.stringify(outside)}; touch ${JSON.stringify(join(workspace, "w"))}; true`;
    const run = await prepare(own, ["/bin/sh", "-c", script]);
    try {
      expect(spawnSync(run.executable, run.argv, { cwd: own }).status).toBe(0);
      expect(existsSync(join(own, "inside"))).toBe(true);
      expect(existsSync(outside)).toBe(false);
      expect(existsSync(join(workspace, "w"))).toBe(false);
    } finally {
      rmSync(outside, { force: true });
    }
  },
);

function git(...args: string[]): string {
  const identity = ["-c", "user.name=a", "-c", "user.email=a@b"];
  const ran = spawnSync("git", [...identity, ...args], { encoding: "utf8" });
  expect(ran.stderr + ran.status).toMatch(/0$/u);
  return ran.stdout;
}

it.runIf(sandboxTool)(
  "a sandboxed command in a worktree there reads the person's repository and cannot change it",
  async () => {
    const { root, own, prepare } = folders(homedir());
    const repository = join(root, "repository");
    git("init", "-q", repository);
    git("-C", repository, "commit", "-q", "--allow-empty", "-m", "first");
    const tree = join(own, "work");
    git("-C", repository, "worktree", "add", "-q", "-b", "bench", tree);
    setSandbox("workspace");
    const script =
      "git log --format=%s; git branch planted; echo gitdir: /tmp > .git; echo x > made";
    const run = await prepare(tree, ["/bin/sh", "-c", script]);
    const ran = spawnSync(run.executable, run.argv, { cwd: tree, encoding: "utf8" });
    expect(ran.stdout).toBe("first\n");
    expect(existsSync(join(tree, "made"))).toBe(true);
    expect(git("-C", tree, "branch", "--format=%(refname:short)")).not.toContain("planted");
  },
);
