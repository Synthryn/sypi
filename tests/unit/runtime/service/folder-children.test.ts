import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { fixture } from "./isolated-child.fixture.ts";

function role(folder: string, name: string): void {
  mkdirSync(join(folder, ".sypi", "agents"), { recursive: true });
  writeFileSync(
    join(folder, ".sypi", "agents", `${name}.md`),
    `---\nname: ${name}\n---\nLook only.\n`,
  );
}

it("an agent started from a window in another folder works in that folder, not the launch folder", async () => {
  const f = await fixture();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    f.setChildCommand("child");
    const { status, raised } = await f.runIn(outside, "Use one child", {
      command: "allow-once",
    });
    expect(status).toBe("completed");
    expect(raised).toMatchObject({ action: { cwd: realpathSync(outside) } });
    expect(readFileSync(join(outside, "child.txt"), "utf8")).toBe("ran");
    expect(existsSync(join(f.workspaceDirectory, "child.txt"))).toBe(false);
  } finally {
    await f.close();
  }
});

it("an agent asked for its own copy from another folder works in a copy of that folder", async () => {
  const f = await fixture();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "outside.txt"), "outside");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: outside,
      });
    git("init", "-q");
    git("add", "outside.txt");
    git("commit", "-qm", "init");
    f.setChildCommand("child");
    const { status, raised } = await f.runIn(outside, "Use isolated child", {
      command: "allow-once",
    });
    expect(status).toBe("completed");
    expect(f.toolResults.join("")).toContain("isolated-completed");
    const copy = String((raised?.["action"] as { cwd?: string } | undefined)?.cwd);
    // The copy is of the window's folder: its files, its repository, and the child's edit stays there.
    expect(readFileSync(join(copy, "outside.txt"), "utf8")).toBe("outside");
    expect(readFileSync(join(copy, "child.txt"), "utf8")).toBe("ran");
    expect(existsSync(join(copy, "note.txt"))).toBe(false);
    // Git names folders with forward slashes on Windows.
    expect(
      resolve(
        String(
          execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
            cwd: copy,
          }),
        ).trim(),
      ),
    ).toBe(join(realpathSync(outside), ".git"));
    expect(existsSync(join(outside, "child.txt"))).toBe(false);
    expect(existsSync(join(f.workspaceDirectory, "child.txt"))).toBe(false);
  } finally {
    await f.close();
  }
});

it("an agent started from another folder is offered that folder's agent files, not the launch folder's", async () => {
  const f = await fixture();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    role(outside, "outsider");
    role(f.workspaceDirectory, "launcher");
    await expect(f.runIn(outside, "List child roles")).resolves.toMatchObject({
      status: "completed",
    });
    expect(f.toolResults.join("")).toContain("roles:review,outsider");
    expect(f.toolResults.join("")).not.toContain("launcher");
  } finally {
    await f.close();
  }
});

it("with copies turned off, an agent asked for its own copy is refused and the agent is told why", async () => {
  const f = await fixture({ isolation: false });
  try {
    await expect(f.runIn(f.workspaceDirectory, "Use isolated child")).resolves.toMatchObject({
      status: "completed",
    });
    expect(f.toolResults.join("")).toContain("refused-isolation-off");
  } finally {
    await f.close();
  }
});

it("an agent started from another folder reads that folder's files, not the launch folder's", async () => {
  const f = await fixture();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "note.txt"), "outside note");
    f.setChildCommand("read:note.txt");
    await expect(f.runIn(outside, "Use one child", { files: "allow-once" })).resolves.toMatchObject(
      {
        status: "completed",
        filesAsked: [realpathSync(join(outside, "note.txt"))],
      },
    );
    expect(f.childResults.at(-1)).toContain("outside note");
  } finally {
    await f.close();
  }
});

it("an agent started from another folder reads under the grants kept for that folder", async () => {
  const f = await fixture();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "note.txt"), "outside note");
    f.setChildCommand("read:note.txt");
    await expect(
      f.runIn(outside, "Read note.txt", { files: "always-workspace" }),
    ).resolves.toMatchObject({ status: "completed" });
    await expect(f.runIn(outside, "Use one child")).resolves.toMatchObject({
      status: "completed",
      filesAsked: [],
    });
    expect(f.childResults.at(-1)).toContain("outside note");
  } finally {
    await f.close();
  }
});

it("an agent started from another folder asks as that folder's own agent and can be allowed for the session", async () => {
  const f = await fixture();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    f.setChildCommand("child");
    const ran = await f.runIn(outside, "Use one child", { command: "session" });
    expect(ran).toMatchObject({ status: "completed", raised: { rationale: "leave a marker" } });
    expect(readFileSync(join(outside, "child.txt"), "utf8")).toBe("ran");
  } finally {
    await f.close();
  }
});
