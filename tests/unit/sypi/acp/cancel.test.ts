import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { start } from "../headless/harness.ts";
import { editor, init, newSession, words } from "./editor.ts";

describe("sypi --acp cancel", () => {
  it("stops a prompt cancelled while its linked files are still being read", async () => {
    const runtime = await start();
    writeFileSync(join(runtime.workspace, "note.txt"), "note");
    let sessionId = "";
    let sent = false;
    const e = await editor(runtime, {
      fs: () => {
        // The cancel reaches the server before the read's answer does.
        if (!sent) e.notify("session/cancel", { sessionId });
        sent = true;
        return "note";
      },
    });
    await init(e, true);
    sessionId = await newSession(e);
    const link = {
      type: "resource_link",
      name: "note",
      uri: pathToFileURL(join(runtime.workspace, "note.txt")).href,
    };
    expect(
      await e.call("session/prompt", { sessionId, prompt: [...words("cancel me early"), link] }),
    ).toEqual({ stopReason: "cancelled" });
    expect(runtime.bodies.some((b) => b.includes("cancel me early"))).toBe(false);
    await e.close();
  }, 60_000);
});
