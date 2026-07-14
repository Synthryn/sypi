import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { activeProfile, writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import profileExtension, {
  buildProfileMenu,
  createProfilePicker,
  profileSummary,
} from "./index.ts";

/** Identity SelectListTheme so the picker builds without an initialized theme. */
const FAKE_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

async function setup(): Promise<Harness> {
  const h = createHarness();
  writeProfile({ name: "work", theme: "maple", model: "anthropic/claude-x" });
  writeProfile({ name: "personal" });
  await h.load(profileExtension);
  return h;
}

/** Read the getArgumentCompletions the extension registered (untyped on the harness). */
function completionsOf(
  h: Harness,
): ((prefix: string) => Array<{ value: string }> | null) | undefined {
  const cmd = h.commands.get("profile");
  return (
    cmd as unknown as { getArgumentCompletions?: (p: string) => Array<{ value: string }> | null }
  ).getArgumentCompletions;
}

describe("jardopi-profile", () => {
  it("summarizes theme and provider hints from the profile JSON", () => {
    expect(profileSummary({ name: "work", theme: "maple", model: "anthropic/claude-x" })).toBe(
      "theme:maple · anthropic",
    );
    expect(profileSummary({ name: "bare" })).toBe("(no details)");
    expect(profileSummary(undefined)).toBe("(unreadable)");
  });

  it("builds picker rows, marks the active profile with * and points activeIndex at it", async () => {
    await setup();

    const menu = buildProfileMenu();

    // listProfiles sorts: ["personal", "work"]; default active is "personal".
    expect(menu.active).toBe("personal");
    expect(menu.activeIndex).toBe(0);
    expect(menu.items[0]).toEqual({
      value: "personal",
      label: "personal *",
      description: "(no details)",
    });
    expect(menu.items[1]).toEqual({
      value: "work",
      label: "work",
      description: "theme:maple · anthropic",
    });
  });

  it("factory preselects the active row and resolves on select / undefined on cancel", async () => {
    await setup();
    const menu = buildProfileMenu();

    let resolved: string | undefined = "sentinel";
    const list = createProfilePicker(menu.items, menu.activeIndex, FAKE_THEME, (value) => {
      resolved = value;
    });

    expect(list.getSelectedItem()?.value).toBe("personal");

    const work: SelectItem = { value: "work", label: "work" };
    list.onSelect?.(work);
    expect(resolved).toBe("work");

    resolved = "sentinel";
    list.onCancel?.();
    expect(resolved).toBeUndefined();
  });

  it("switches and persists to state.json via the arg fast-path", async () => {
    const h = await setup();

    await h.runCommand("profile", "work");

    expect(activeProfile()).toBe("work");
    const state = readFileSync(join(h.home, "jardopi", "state.json"), "utf8");
    expect(state).toContain("work");
    expect(h.notifications.at(-1)).toEqual({ message: "profile: work", level: "info" });
  });

  it("leaves the active profile unchanged when the picker is cancelled (custom returns undefined)", async () => {
    const h = await setup();
    await h.runCommand("profile", "work");
    const before = h.notifications.length;

    await h.runCommand("profile", "");

    expect(activeProfile()).toBe("work");
    // Cancel path notifies nothing.
    expect(h.notifications.length).toBe(before);
  });

  it("warns when no profiles exist", async () => {
    const h = createHarness();
    await h.load(profileExtension);

    await h.runCommand("profile", "");

    expect(h.notifications.at(-1)).toEqual({ message: "no profiles found", level: "warning" });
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

  it("offers argument completions filtered by prefix", async () => {
    const h = await setup();
    const complete = completionsOf(h);

    expect(complete?.("w")?.map((c) => c.value)).toEqual(["work"]);
    expect(complete?.("")?.map((c) => c.value)).toEqual(["personal", "work"]);
    expect(complete?.("zzz")).toBeNull();
  });
});

// Formerly the `jardopi install` CLI seeded these (ported here per T-081).
describe("jardopi-profile seeding (session_start)", () => {
  it("seeds personal/work profiles + state.json on first session", async () => {
    const h = createHarness();
    await h.load(profileExtension);
    await h.emit("session_start", {});

    const personal = join(h.home, "jardopi", "profiles", "personal.json");
    const work = join(h.home, "jardopi", "profiles", "work.json");
    expect(existsSync(personal)).toBe(true);
    expect(existsSync(work)).toBe(true);
    expect(JSON.parse(readFileSync(personal, "utf8"))).toEqual({ permissions: "personal" });
    expect(JSON.parse(readFileSync(work, "utf8"))).toEqual({ permissions: "work" });
    expect(activeProfile()).toBe("personal");
  });

  it("never overwrites an existing profile or state on a later session", async () => {
    const h = createHarness();
    // A user-edited profile + a non-default active profile must survive re-seed.
    writeProfile({ name: "personal", theme: "custom", permissions: "readonly" });
    await h.load(profileExtension);
    await h.emit("session_start", {});
    await h.emit("session_start", {});

    const personal = join(h.home, "jardopi", "profiles", "personal.json");
    expect(JSON.parse(readFileSync(personal, "utf8"))).toEqual({
      theme: "custom",
      permissions: "readonly",
    });
  });
});
