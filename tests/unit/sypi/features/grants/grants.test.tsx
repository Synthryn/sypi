import { CHOICE_ROLE } from "../../../../helpers/sytui-version.ts";
import { afterEach, describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import type { SettingDefinition } from "../../../../../apps/sypi/src/config/registry.ts";
import {
  inMemoryGrants,
  type GrantRecord,
  type GrantsSource,
  type InMemoryGrants,
} from "../../../../../apps/sypi/src/runtime/grants.ts";
import { grantsConfig } from "../../../../../apps/sypi/src/config/domains/grants.ts";
import { createGrants } from "../../../../../apps/sypi/src/features/grants/model.ts";
import { toolSwitches } from "./switches.ts";
import { attachPoint, liveSource, mountFeature } from "../testing.tsx";
import {
  GRANTS_FORGET,
  GRANTS_OPEN,
  grantsFeature,
} from "../../../../../apps/sypi/src/features/grants/index.tsx";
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
  overrides?: ReadonlyMap<string, unknown>,
) {
  const watched: InMemoryGrants = {
    ...source,
    list: (...args) => {
      const answer = source.list(...args);
      listed.push(answer);
      return answer;
    },
  };
  const switches = toolSwitches(overrides);
  const m = await mountFeature(
    grantsFeature({ source: watched, tools: switches.tools }),
    ["palette"],
    {
      settings,
      columns: 110,
      rows: 70,
    },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(GRANTS_OPEN, profile);
  await m.settle();
  await Promise.all(listed.splice(0));
  await m.settle();
  return { ...m, source, settings: switches.settings };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
/** A cell in the middle of the page body, where the wheel scrolls it. */
const BODY = { nodeId: null, role: null, name: null, text: "", column: 50, row: 35 } as const;
/** Presses a button as a person would: wheel the page down until it is on screen, then click it. */
const press = async (m: Mounted, name: RegExp, role: typeof CHOICE_ROLE = "button") => {
  for (let notch = 0; notch < 40 && m.view.getByRole(role, { name }).row === null; notch++) {
    await m.view.user.scroll(BODY, 1);
    await m.settle();
  }
  await m.view.user.press(m.view.getByRole(role, { name }));
  await m.settle();
};

/** Grants opened on `initial`, behind an attach hook the test fires. */
async function openAttached(initial: GrantsSource) {
  const live = liveSource(initial);
  const attach = attachPoint();
  const m = await mountFeature(
    grantsFeature({ source: live.source, tools: toolSwitches().tools, onAttach: attach.onAttach }),
    ["palette"],
    { columns: 110, rows: 70 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(GRANTS_OPEN);
  await m.settle();
  return { live, m, attach };
}

/** A runtime that serves the profile but refuses to list its grants. */
const refusing = (source: GrantsSource): GrantsSource => ({
  ...source,
  list: () => Promise.resolve({ ok: false, reason: "the starting runtime refused" }),
});

describe("grants and an attaching runtime", () => {
  it("a list the starting runtime refused is read again once the runtime attaches", async () => {
    const real = inMemoryGrants({ profile: "main", grants: [FILE] });
    const { live, m, attach } = await openAttached(refusing(real));
    expect(m.view.frame()).not.toContain("read files exact src/note");
    live.attach(real);
    attach.fire();
    await m.settle();
    expect(m.view.frame()).toContain("read files exact src/note");
  });

  it("a list already shown is not read again when a runtime attaches", async () => {
    const { live, m, attach } = await openAttached(
      inMemoryGrants({ profile: "main", grants: [FILE] }),
    );
    const before = live.reads();
    attach.fire();
    await m.settle();
    expect(live.reads()).toBe(before);
  });

  it("stops following attaches once uninstalled", async () => {
    const { live, m, attach } = await openAttached(
      refusing(inMemoryGrants({ profile: "main", grants: [FILE] })),
    );
    const before = live.reads();
    m.uninstall();
    attach.fire();
    await m.settle();
    expect(live.reads()).toBe(before);
  });
});

describe("effective grants", () => {
  it("opened before the runtime serves a profile, waits and lists once it attaches", async () => {
    const real = inMemoryGrants({ profile: "main", grants: [FILE] });
    let served = false;
    const attach = attachPoint();
    const m = await mountFeature(
      grantsFeature({
        source: { ...real, profile: () => (served ? real.profile() : undefined) },
        tools: toolSwitches().tools,
        onAttach: attach.onAttach,
      }),
      ["palette"],
      { columns: 110, rows: 70 },
    );
    unmount = () => m.view.unmount();
    await m.actions.run(GRANTS_OPEN);
    await m.settle();
    expect(m.view.frame()).not.toContain("no profile is open");
    expect(m.view.frame()).not.toContain("read files exact src/note");
    served = true;
    attach.fire();
    await m.settle();
    expect(m.view.frame()).toContain("read files exact src/note");
    expect(m.view.frame()).toContain("Profile main");
  });

  it("stays ready while a loaded page reads the list again", async () => {
    const grants = createGrants(inMemoryGrants({ profile: "main", grants: [FILE] }), () =>
      grantsConfig((definition) => definition.default),
    );
    await grants.open(undefined);
    const seen: string[] = [];
    grants.state.subscribe(() => seen.push(grants.state.get().status));
    await grants.refresh();
    expect(new Set([...seen, grants.state.get().status])).toEqual(new Set(["ready"]));
  });
  it("describes what each grant allows, where, and its source", async () => {
    const m = await mount(inMemoryGrants({ profile: "main", grants: [FILE, COMMAND, GONE] }), {
      grants: { showRevoked: true },
    });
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
    await press(m, /^Revoke src\/note$/u);
    expect(m.view.frame()).toContain("Permission change unconfirmed: persistence unavailable");
    // Nothing more is sent until the list is read again.
    await press(m, /^Revoke src\/note$/u);
    expect(source.revoked).toEqual([]);
    await press(m, /Refresh permissions/u);
    expect(m.view.frame()).not.toContain("unconfirmed");
    await press(m, /^Revoke src\/note$/u);
    expect(source.revoked).toEqual(["grant-7"]);
    expect(m.view.frame()).toContain("Revoked src/note");
    // A revoked grant leaves the list unless "Show revoked" is on.
    expect(m.view.frame()).not.toContain("read files exact src/note");
    expect(source.profile()).toBe("main");
  });

  it("a list that moved on since it was displayed is refused, not revoked blindly", async () => {
    const source = inMemoryGrants({ profile: "main", grants: [FILE, COMMAND] });
    const m = await mount(source);
    const listing = await source.list("main");
    if (!listing.ok) throw new Error("no list");
    await source.revoke(listing.view, COMMAND);
    await press(m, /^Revoke src\/note$/u);
    expect(m.view.frame()).toContain("Permission change unconfirmed: the permissions changed");
    expect(source.revoked).toEqual(["grant-8"]);
    await press(m, /Refresh permissions/u);
    await press(m, /^Revoke src\/note$/u);
    expect(source.revoked).toEqual(["grant-8", "grant-7"]);
  });

  it("labels, revoked rows and the list length are settings", async () => {
    const m = await mount(inMemoryGrants({ profile: "main", grants: [FILE, COMMAND, GONE] }), {
      grants: {
        revokeLabel: "Withdraw {name}",
        showRevoked: false,
        listLimit: 1,
        moreLabel: "{count} not shown",
        fileLine: "{operations} {path}",
      },
    });
    const frame = m.view.frame();
    expect(frame).toContain("Withdraw src/note");
    expect(frame).toContain("read src/note");
    expect(frame).not.toContain("docs/**");
    expect(frame).toContain("1 not shown");
    expect(frame).not.toContain("/usr/bin/git");
  });

  it("forgets every remembered approval only after the person confirms", async () => {
    const source = inMemoryGrants({ profile: "main", grants: [FILE, COMMAND, GONE] });
    const m = await mount(source);
    await press(m, /Forget all remembered approvals/u);
    // Asking changes nothing; keeping the approvals leaves them in force.
    expect(source.revoked).toEqual([]);
    expect(m.view.frame()).toContain("Forget all 2 remembered approvals?");
    await press(m, /^Keep$/u);
    expect(source.revoked).toEqual([]);
    expect(m.view.frame()).toContain("read files exact src/note");

    await press(m, /Forget all remembered approvals/u);
    await press(m, /^Forget all$/u);
    // Only the two active grants were revoked; the already revoked one is not touched again.
    expect(source.revoked.toSorted()).toEqual(["grant-7", "grant-8"]);
    expect(m.view.frame()).toContain("Forgot 2 approvals");
    expect(m.view.frame()).not.toContain("read files exact src/note");
  });

  it("/forget-approvals opens the same confirmation without touching anything first", async () => {
    const source = inMemoryGrants({ profile: "main", grants: [FILE, COMMAND, GONE] });
    const m = await mount(source);
    await m.actions.run(GRANTS_FORGET);
    await m.settle();
    expect(source.revoked).toEqual([]);
    expect(m.view.frame()).toContain("Forget all 2 remembered approvals?");
  });

  it("offers nothing to forget when no approval is in force, and the button is a setting", async () => {
    const empty = await mount(inMemoryGrants({ profile: "main", grants: [GONE] }));
    const forget = { name: /Forget all remembered approvals/u };
    expect(empty.view.queryByRole("button", { ...forget, disabled: true })).not.toBeNull();
    await press(empty, /Forget all remembered approvals/u);
    expect(empty.view.frame()).not.toContain("Forget all 0 remembered");
    await unmount?.();
    const some = await mount(inMemoryGrants({ profile: "main", grants: [FILE] }));
    expect(some.view.queryByRole("button", { ...forget, disabled: false })).not.toBeNull();
    await unmount?.();
    const hidden = await mount(inMemoryGrants({ profile: "main", grants: [FILE] }), {
      grants: { allowForgetAll: false },
    });
    expect(hidden.view.frame()).not.toContain("Forget all remembered approvals");
  });

  it("says when nothing is granted", async () => {
    const m = await mount(inMemoryGrants({ profile: "main" }));
    expect(m.view.frame()).toContain("No permission is granted.");
  });

  it("scheduled runs stay read only until pre-approved, then follow the grants the person allows", async () => {
    const source = inMemoryGrants({ profile: "main", grants: [FILE, COMMAND] });
    const m = await mount(source, {
      grants: {
        unattendedDefaultPackages: "local:sypi-scheduler/scheduler, local:sypi-heartbeat/heartbeat",
      },
    });
    expect(await source.unattended("main")).toEqual({
      ok: true,
      value: { mode: "read-only", grantIds: [] },
    });
    expect(m.view.frame()).toContain("Scheduled and heartbeat runs");
    expect(m.view.frame()).not.toContain("Warning: with pre-approved on");
    await press(m, /^Pre-approved$/u, CHOICE_ROLE);
    expect(m.view.frame()).toContain("Warning: with pre-approved on");
    expect(m.view.frame()).toContain("Saved. Runs that start from now on follow it.");
    await press(m, /^Allow src\/note in scheduled runs$/u);
    expect(await source.unattended("main")).toEqual({
      ok: true,
      value: {
        mode: "pre-approved",
        grantIds: ["grant-7"],
        packages: ["local:sypi-scheduler/scheduler", "local:sypi-heartbeat/heartbeat"],
      },
    });
    expect(m.view.frame()).toContain("Stop allowing src/note");
    // The packages the setting names are preselected, and the list is editable.
    expect(m.view.frame()).toContain("Stop allowing scheduler");
    await press(m, /Stop allowing heartbeat/u);
    expect(await source.unattended("main")).toMatchObject({
      value: { packages: ["local:sypi-scheduler/scheduler"] },
    });
    await press(m, /^Stop allowing src\/note$/u);
    await press(m, /^Read only$/u, CHOICE_ROLE);
    expect(await source.unattended("main")).toMatchObject({
      value: { mode: "read-only", grantIds: [] },
    });
    expect(m.view.frame()).not.toContain("Warning: with pre-approved on");
  });

  it("the scheduled-runs wording is a setting", async () => {
    const m = await mount(inMemoryGrants({ profile: "main", grants: [FILE] }), {
      grants: { unattendedTitle: "While you are away", unattendedPreApproved: "Pre-agreed" },
    });
    expect(m.view.frame()).toContain("While you are away");
    await press(m, /^Pre-agreed$/u, CHOICE_ROLE);
    expect(m.view.frame()).toContain("Allow src/note in scheduled runs");
  });
});

describe("tool switches", () => {
  const SETTING = "tools.allowed";
  const allowed = (m: Mounted) =>
    m.settings.effective(SETTINGS.get(SETTING) as SettingDefinition<string>).value;

  it("withdraws one tool and offers it again, leaving the others on", async () => {
    const m = await mount(inMemoryGrants({ profile: "main" }));
    expect(m.view.frame()).toContain("edit: on");
    await press(m, /Turn off edit/u);
    expect(allowed(m)).toBe("read,search,workspace_search,glob,write,command,todo,wait");
    expect(m.view.frame()).toContain("edit: off");
    expect(m.view.frame()).toContain("read: on");
    expect(m.view.frame()).toContain("Applies when the runtime next starts.");
    await press(m, /Turn on edit/u);
    expect(allowed(m)).toBe("");
    expect(m.view.frame()).toContain("edit: on");
  });

  it("starts from a --tools override and refuses to turn the last tool off", async () => {
    const m = await mount(
      inMemoryGrants({ profile: "main" }),
      {},
      undefined,
      new Map([[SETTING, "read"]]),
    );
    expect(m.view.frame()).toContain("read: on");
    expect(m.view.frame()).toContain("write: off");
    await press(m, /Turn off read/u);
    expect(m.view.frame()).toContain("At least one tool stays on.");
    expect(m.view.frame()).toContain("read: on");
    await press(m, /Turn on write/u);
    expect(m.view.frame()).toContain("write: on");
  });
});
