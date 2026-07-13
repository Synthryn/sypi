import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { activeProfile, writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import profileExtension from "./index.ts";

async function setup(): Promise<Harness> {
  const h = createHarness();
  writeProfile({ name: "work" });
  writeProfile({ name: "personal" });
  await h.load(profileExtension);
  return h;
}

describe("jardopi-profile", () => {
  it("switches the active profile and persists it to state.json", async () => {
    const h = await setup();

    await h.runCommand("profile", "work");

    expect(activeProfile()).toBe("work");
    const state = readFileSync(join(h.home, "jardopi", "state.json"), "utf8");
    expect(state).toContain("work");
    expect(h.notifications.at(-1)?.message).toBe("profile: work");
  });

  it("lists all profiles with the active one marked when called without args", async () => {
    const h = await setup();

    await h.runCommand("profile", "");

    const listing = h.notifications.at(-1);
    expect(listing?.message).toContain("work");
    expect(listing?.message).toContain("personal");
    expect(listing?.message).toContain("* personal (active)");
  });

  it("notifies at error level on an unknown profile and keeps the active one", async () => {
    const h = await setup();
    await h.runCommand("profile", "work");

    await h.runCommand("profile", "ghost");

    const last = h.notifications.at(-1);
    expect(last?.level).toBe("error");
    expect(last?.message).toContain("ghost");
    expect(activeProfile()).toBe("work");
  });
});
