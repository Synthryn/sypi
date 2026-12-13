import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fixture } from "./isolated-child.fixture.ts";

it("an agent started from a window in another folder works in that folder, not the launch folder", async () => {
  const f = await fixture();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    f.setChildCommand("child");
    const { status, raised } = await f.runIn(outside, "Use one child", true);
    expect(status).toBe("completed");
    expect(raised).toMatchObject({ action: { cwd: realpathSync(outside) } });
    expect(readFileSync(join(outside, "child.txt"), "utf8")).toBe("ran");
    expect(existsSync(join(f.workspaceDirectory, "child.txt"))).toBe(false);
  } finally {
    await f.close();
  }
}, 60_000);

it("an agent asked for its own copy from another folder is refused, and the agent is told why", async () => {
  const f = await fixture();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    // The run goes on, and the user sees the refusal in the tool's row of the transcript.
    await expect(f.runIn(outside, "Use isolated child")).resolves.toMatchObject({
      status: "completed",
      transcript: expect.arrayContaining([
        expect.objectContaining({
          kind: "tool",
          status: "completed",
          content: expect.stringContaining("refused-isolation-folder"),
        }),
      ]),
    });
    expect(f.toolResults.join("")).toContain("refused-isolation-folder");
  } finally {
    await f.close();
  }
}, 60_000);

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
}, 60_000);
