import { readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { write } from "../../../tests/helpers/git-repo.ts";
import { grantOf } from "../src/config.ts";
import { hooksApp, reply, type Script } from "./harness.ts";

const build = {
  type: "tool_use",
  id: "command-1",
  name: "command",
  input: {
    executable: realpathSync(process.execPath),
    argv: ["-e", "console.log('built')"],
    cwd: ".",
    why: "Build",
  },
};
const readme = { type: "tool_use", id: "read-1", name: "read", input: { path: "README.md" } };
const editReadme = {
  type: "tool_use",
  id: "edit-1",
  name: "edit",
  input: {
    path: "README.md",
    expectedRevision: `sha256:${"0".repeat(64)}`,
    replacement: "changed\n",
  },
};
const results = (raw: string) => raw.split('"type":"tool_result"').length - 1;
/** A hook that runs a one-line node program. */
const hook = (
  id: string,
  event: string,
  script: string,
  extra: Record<string, unknown> = {},
  matcher: string[] = [],
  args: string[] = [],
) => {
  const command = [process.execPath, "-e", script, ...args];
  return {
    id,
    event,
    command,
    ...(matcher.length ? { matcher } : {}),
    ...extra,
  };
};

const buildThenAnswer: Script = (raw) =>
  results(raw) === 0 && raw.includes("Build it")
    ? reply(build)
    : reply({ type: "text", text: "Done" });

it("prompt: a hook's output is given to the model on that turn's request, and /hooks shows its last run", async () => {
  const app = await hooksApp({
    parent: () => reply({ type: "text", text: "Hi" }),
    settings: { hooks: [hook("branch", "prompt", "console.log('CURRENT-BRANCH=feature-x')")] },
  });
  try {
    expect(await app.submit("Hello")).toMatchObject({ params: { status: "completed" } });
    expect(app.parentBodies.at(-1)).toContain("CURRENT-BRANCH=feature-x");
    const panel = await app.command("");
    expect(panel).toContain("branch · prompt");
    expect(panel).toContain("ok · exit 0");
  } finally {
    await app.close();
  }
});

it("post-tool: the output of a hook run after a command reaches the model's next request", async () => {
  const app = await hooksApp({
    parent: buildThenAnswer,
    settings: {
      hooks: [
        hook("verify", "post-tool", "console.log('VERIFIED-BUILD'); process.exit(1)", {}, [
          "command",
        ]),
      ],
    },
  });
  try {
    expect(await app.submit("Build it")).toMatchObject({ params: { status: "completed" } });
    const last = app.parentBodies.at(-1) ?? "";
    expect(last).toContain("VERIFIED-BUILD");
    expect(last).toContain("verify");
    expect(await app.command("")).toContain("verify · post-tool command");
  } finally {
    await app.close();
  }
});

it("pre-tool: a hook that exits 2 refuses the call with its message and the file stays as it was", async () => {
  const app = await hooksApp({
    parent: (raw) =>
      results(raw) === 0 ? reply(editReadme) : reply({ type: "text", text: "Noted" }),
    settings: {
      hooks: [
        hook("frozen", "pre-tool", "console.error('README.md is frozen'); process.exit(2)", {}, [
          "README.md",
        ]),
      ],
    },
  });
  try {
    write(app.repo.root, "README.md", "hello\n");
    await app.submit("Update the readme");
    expect(readFileSync(join(app.repo.root, "README.md"), "utf8")).toBe("hello\n");
    expect(app.parentBodies.at(-1)).toContain("README.md is frozen");
    expect(await app.command("")).toContain("denied");
    // The refused call is a card in the transcript with the hook's own words.
    const card = (await app.transcript()).find((row) => row.title.includes("Refused"));
    expect(card).toMatchObject({
      kind: "tool",
      tool: "edit",
      refused: true,
      status: "failed",
      title: "shell-hooks · Refused: Edit README.md",
    });
    expect(card?.content).toContain("README.md is frozen");
  } finally {
    await app.close();
  }
});

it("a hook without its grant never runs; /hooks shows the grant to add", async () => {
  const stray = hook("frozen", "pre-tool", "process.exit(2)", {}, ["README.md"]);
  const app = await hooksApp({
    parent: (raw) =>
      results(raw) === 0 ? reply(readme) : reply({ type: "text", text: "Read it" }),
    // A grant pasted into the settings, correct digest and all, allows nothing.
    settings: {
      hooks: [
        {
          ...stray,
          grant: grantOf({ event: "pre-tool", matcher: ["README.md"], command: stray.command }),
        },
      ],
    },
    approve: false,
  });
  try {
    write(app.repo.root, "README.md", "hello\n");
    await app.submit("Look at the readme");
    expect(app.parentBodies.at(-1)).not.toContain("refused");
    expect(await app.command("")).toContain(
      `type /hooks grant frozen ${grantOf({ event: "pre-tool", matcher: ["README.md"], command: stray.command })}`,
    );
  } finally {
    await app.close();
  }
});

it("invalid settings are named by /hooks and block nothing", async () => {
  const app = await hooksApp({
    parent: () => reply({ type: "text", text: "Hi" }),
    settings: { hooks: [{ id: "bad", event: "pre-tool", command: ["x"], timeout: 99 }] },
  });
  try {
    expect(await app.submit("Hello")).toMatchObject({ params: { status: "completed" } });
    expect(await app.command("")).toContain("timeout is a whole number from 1 to 4");
  } finally {
    await app.close();
  }
});

const readA = { type: "tool_use", id: "read-2", name: "read", input: { path: "a.txt" } };
const readsThenAnswers: Script = (raw) =>
  results(raw) === 0 && raw.includes("Look") ? reply(readA) : reply({ type: "text", text: "Read" });

it("post-tool: a read completes like any call, so a hook matching it runs and feeds the model", async () => {
  const app = await hooksApp({
    parent: readsThenAnswers,
    settings: {
      hooks: [hook("lint", "post-tool", "console.log('READ-WAS-CHECKED')", {}, ["read"])],
    },
  });
  try {
    expect(await app.submit("Look at it")).toMatchObject({ params: { status: "completed" } });
    expect(app.parentBodies.at(-1)).toContain("READ-WAS-CHECKED");
    expect(await app.command("")).toContain("lint · post-tool");
  } finally {
    await app.close();
  }
});

/** A hook that fails (exit 1, saying why) every time it runs. */
const failing = (extra: Record<string, unknown> = {}) =>
  hook("gate", "turn-end", "console.log('TESTS-FAILED'); process.exit(1)", {
    failure: "deny",
    ...extra,
  });
/** The model finishes until it is told to continue, then says it fixed things. */
const fixesWhenTold: Script = (raw) =>
  reply({ type: "text", text: raw.includes("asked you to continue") ? "Fixed it" : "Done" });

it("turn-end: a failing hook set to deny keeps the agent working, says so in the transcript, and the next request carries its output", async () => {
  const marker = join(realpathSync(tmpdir()), `sypi-gate-${process.pid}-${Date.now()}`);
  const once = hook(
    "gate",
    "turn-end",
    `const f=require('fs'); if (f.existsSync(${JSON.stringify(marker)})) process.exit(0); f.writeFileSync(${JSON.stringify(marker)}, ''); console.log('TESTS-FAILED'); process.exit(1)`,
    { failure: "deny" },
  );
  const app = await hooksApp({ parent: fixesWhenTold, settings: { hooks: [once] } });
  try {
    expect(await app.submit("Finish the work")).toMatchObject({ params: { status: "completed" } });
    expect(app.parentBodies).toHaveLength(2);
    const second = app.parentBodies[1] ?? "";
    expect(second).toContain("Shell hooks asked you to continue");
    expect(second).toContain("TESTS-FAILED");
    const rows = await app.transcript();
    expect(rows.find((row) => row.kind === "system")).toMatchObject({
      title: "continuation",
      content: 'continued by Shell hooks: Hook "gate" failed (exit 1)',
    });
    // The reply before the continuation stays; the closing reply is the turn's own row.
    expect(rows.filter((row) => row.kind === "assistant").map((row) => row.content)).toEqual([
      "Done",
      "Fixed it",
    ]);
  } finally {
    await app.close();
    rmSync(marker, { force: true });
  }
});

it("turn-end: a hook that never passes cannot hold the turn open past the continuation limit", async () => {
  const app = await hooksApp({ parent: fixesWhenTold, settings: { hooks: [failing()] } });
  try {
    expect(await app.submit("Finish the work")).toMatchObject({ params: { status: "completed" } });
    // The first answer plus the default of three continuations.
    expect(app.parentBodies).toHaveLength(4);
    expect(await app.command("")).toContain("gate · turn-end");
  } finally {
    await app.close();
  }
});

it("turn-end: without failure deny a failing hook never keeps the agent working", async () => {
  const app = await hooksApp({
    parent: fixesWhenTold,
    settings: { hooks: [failing({ failure: "allow" })] },
  });
  try {
    expect(await app.submit("Finish the work")).toMatchObject({ params: { status: "completed" } });
    expect(app.parentBodies).toHaveLength(1);
  } finally {
    await app.close();
  }
});
