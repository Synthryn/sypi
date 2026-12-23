import { describe, expect, it } from "vitest";
import { start } from "../headless/harness.ts";
import { editor, init, newSession, words } from "./editor.ts";
import { eventually } from "../../../helpers/eventually.ts";

describe("sypi --acp updates", () => {
  it("lists the commands after session/new", async () => {
    const e = await editor(await start());
    await init(e);
    const sessionId = await newSession(e);
    await eventually(() =>
      expect(e.updates).toContainEqual({
        sessionUpdate: "available_commands_update",
        availableCommands: expect.any(Array),
      }),
    );
    await e.call("session/prompt", { sessionId, prompt: words("hello") });
    expect(e.text()).toBe("answer 1");
    expect(await e.close()).toBe(0);
  }, 60_000);
});
