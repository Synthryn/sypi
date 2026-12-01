import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGrants, type GrantRecord, type InMemoryGrants } from "../../runtime/grants.ts";
import { mountFeature } from "../testing.tsx";
import { GRANTS_OPEN, grantsFeature } from "./index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const base = {
  schemaVersion: 1 as const,
  profileId: "inactive-profile",
  scope: { kind: "workspace" as const, workspaceId: "workspace" },
  status: "active" as const,
  revision: 7,
  createdByConsentId: "consent",
  createdAt: "2026-10-22",
};
const FILE: GrantRecord = {
  ...base,
  id: "grant-7",
  family: "file",
  selector: { family: "file", operations: ["read"], resource: { kind: "exact", path: "src/note" } },
  source: "manual",
};
const COMMAND: GrantRecord = {
  ...base,
  id: "grant-8",
  family: "command",
  scope: { kind: "all-workspaces" },
  selector: {
    family: "command",
    executable: "/usr/bin/git",
    cwd: { kind: "exact", path: "." },
    environmentDigest: "d",
    mode: "program-in-folder",
  },
  source: "starter",
};
const GONE: GrantRecord = {
  ...FILE,
  id: "grant-9",
  status: "revoked",
  selector: { family: "file", operations: ["write"], resource: { kind: "glob", path: "docs/**" } },
};

/** The listings the page asked for: the mounted page also reads the list from an effect, which can land after the test's next step. */
const listed: Promise<unknown>[] = [];

async function mount(
  source: InMemoryGrants,
  settings: Record<string, Record<string, unknown>> = {},
  profile?: string,
) {
  const watched: InMemoryGrants = {
    ...source,
    list: (...args) => {
      const answer = source.list(...args);
      listed.push(answer);
      return answer;
    },
  };
  const m = await mountFeature(grantsFeature({ source: watched }), ["palette"], {
    settings,
    columns: 110,
    rows: 70,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(GRANTS_OPEN, profile);
  await m.settle();
  await Promise.all(listed.splice(0));
  await m.settle();
  return { ...m, source };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

describe("effective grants", () => {
  it("describes what each grant allows, where, and its source", async () => {
    const m = await mount(inMemoryGrants({ profile: "main", grants: [FILE, COMMAND, GONE] }));
    const frame = m.view.frame();
    expect(frame).toContain("read files exact src/note");
    expect(frame).toContain("this workspace");
    expect(frame).toContain("approved by you");
    expect(frame).toContain("run /usr/bin/git in .: any arguments (high risk)");
    expect(frame).toContain("all workspaces");
    expect(frame).toContain("starter set");
    expect(frame).toContain("write files glob docs/**");
    expect(frame).toContain("revoked");
    expect(frame).toContain("Profile main");
  });

  it("revokes the list it displayed for a profile that is not the active one, and survives a lost reply", async () => {
    const source = inMemoryGrants({ profile: "inactive-profile", active: "main", grants: [FILE] });
    const m = await mount(source, {}, "inactive-profile");
    expect(m.view.frame()).toContain("Profile inactive-profile");
    source.failNext("persistence unavailable");
    await press(m, /Revoke grant-7/u);
    expect(m.view.frame()).toContain("Grant change unconfirmed: persistence unavailable");
    // Nothing more is sent until the list is read again.
    await press(m, /Revoke grant-7/u);
    expect(source.revoked).toEqual([]);
    await press(m, /Refresh grants/u);
    expect(m.view.frame()).not.toContain("unconfirmed");
    await press(m, /Revoke grant-7/u);
    expect(source.revoked).toEqual(["grant-7"]);
    expect(m.view.frame()).toContain("Revoked grant-7");
    expect(m.view.frame()).toContain("revoked");
    expect(m.view.frame()).not.toContain("Revoke grant-7");
    expect(source.profile()).toBe("main");
  });

  it("a list that moved on since it was displayed is refused, not revoked blindly", async () => {
    const source = inMemoryGrants({ profile: "main", grants: [FILE, COMMAND] });
    const m = await mount(source);
    const listing = await source.list("main");
    if (!listing.ok) throw new Error("no list");
    await source.revoke(listing.view, COMMAND);
    await press(m, /Revoke grant-7/u);
    expect(m.view.frame()).toContain("Grant change unconfirmed: the grants changed");
    expect(source.revoked).toEqual(["grant-8"]);
    await press(m, /Refresh grants/u);
    await press(m, /Revoke grant-7/u);
    expect(source.revoked).toEqual(["grant-8", "grant-7"]);
  });

  it("labels, revoked rows and the list length are settings", async () => {
    const m = await mount(inMemoryGrants({ profile: "main", grants: [FILE, COMMAND, GONE] }), {
      grants: {
        revokeLabel: "Withdraw {id}",
        showRevoked: false,
        listLimit: 1,
        moreLabel: "{count} not shown",
        fileLine: "{operations} {path}",
      },
    });
    const frame = m.view.frame();
    expect(frame).toContain("Withdraw grant-7");
    expect(frame).toContain("read src/note");
    expect(frame).not.toContain("docs/**");
    expect(frame).toContain("1 not shown");
    expect(frame).not.toContain("/usr/bin/git");
  });

  it("says when nothing is granted", async () => {
    const m = await mount(inMemoryGrants({ profile: "main" }));
    expect(m.view.frame()).toContain("No permission is granted.");
  });

  it("puts the empty state's action under its words where beside them the words would be squeezed", async () => {
    // A window that is small but not a phone: no tall touch layout, a row of 38 cells to share.
    const m = await mountFeature(
      grantsFeature({ source: inMemoryGrants({ profile: "main" }) }),
      ["palette"],
      { settings: { responsive: { narrowColumns: 20 } }, columns: 40, rows: 30 },
    );
    unmount = () => m.view.unmount();
    await m.actions.run(GRANTS_OPEN);
    await m.settle();
    const lines = m.view.frame().split("\n");
    const words = lines.findIndex((l) => l.includes("No permission is"));
    expect(words).toBeGreaterThan(-1);
    expect(lines.findIndex((l) => l.includes("Refresh grants"))).toBeGreaterThan(words);
  });

  it("scheduled runs stay read only until pre-approved, then follow the grants the person allows", async () => {
    const source = inMemoryGrants({ profile: "main", grants: [FILE, COMMAND] });
    const m = await mount(source);
    expect(await source.unattended("main")).toEqual({
      ok: true,
      value: { mode: "read-only", grantIds: [] },
    });
    expect(m.view.frame()).toContain("Scheduled and heartbeat runs");
    expect(m.view.frame()).not.toContain("Warning: with pre-approved on");
    await press(m, /^Pre-approved$/u);
    expect(m.view.frame()).toContain("Warning: with pre-approved on");
    expect(m.view.frame()).toContain("Saved. Runs that start from now on follow it.");
    await press(m, /Allow grant-7 in scheduled runs/u);
    expect(await source.unattended("main")).toEqual({
      ok: true,
      value: { mode: "pre-approved", grantIds: ["grant-7"] },
    });
    expect(m.view.frame()).toContain("Stop allowing grant-7");
    await press(m, /Stop allowing grant-7/u);
    await press(m, /^Read only$/u);
    expect(await source.unattended("main")).toEqual({
      ok: true,
      value: { mode: "read-only", grantIds: [] },
    });
    expect(m.view.frame()).not.toContain("Warning: with pre-approved on");
  });

  it("the scheduled-runs wording is a setting", async () => {
    const m = await mount(inMemoryGrants({ profile: "main", grants: [FILE] }), {
      grants: { unattendedTitle: "While you are away", unattendedPreApproved: "Pre-agreed" },
    });
    expect(m.view.frame()).toContain("While you are away");
    await press(m, /^Pre-agreed$/u);
    expect(m.view.frame()).toContain("Allow grant-7 in scheduled runs");
  });
});
