import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { write } from "../../git/test/repo.ts";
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
    grant: grantOf({ event: event as never, matcher, command }),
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
}, 60000);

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
}, 60000);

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
  } finally {
    await app.close();
  }
}, 60000);

it("a hook without its grant never runs; /hooks shows the grant to add", async () => {
  const stray = hook("frozen", "pre-tool", "process.exit(2)", {}, ["README.md"]);
  const app = await hooksApp({
    parent: (raw) =>
      results(raw) === 0 ? reply(readme) : reply({ type: "text", text: "Read it" }),
    settings: { hooks: [{ ...stray, grant: "000000000000" }] },
  });
  try {
    write(app.repo.root, "README.md", "hello\n");
    await app.submit("Look at the readme");
    expect(app.parentBodies.at(-1)).not.toContain("refused");
    expect(await app.command("")).toContain(
      `not granted: add \\"grant\\": \\"${grantOf({ event: "pre-tool", matcher: ["README.md"], command: stray.command })}\\"`,
    );
  } finally {
    await app.close();
  }
}, 60000);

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
}, 60000);
