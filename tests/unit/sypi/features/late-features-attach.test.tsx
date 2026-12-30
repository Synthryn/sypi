import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { createEffortOnce } from "../../../../apps/sypi/src/features/effort/once.ts";
import { GRANTS_OPEN } from "../../../../apps/sypi/src/features/grants/index.tsx";
import { MCP_OPEN } from "../../../../apps/sypi/src/features/mcp/index.tsx";
import type { Notice } from "../../../../apps/sypi/src/features/notifications/notifier.ts";
import { observeNotices } from "../../../../apps/sypi/src/features/notifications/observers.ts";
import { SKILLS_OPEN } from "../../../../apps/sypi/src/features/skills/index.tsx";
import { lateFeatures } from "../../../../apps/sypi/src/late-features.ts";
import { inMemoryGrants, type GrantRecord } from "../../../../apps/sypi/src/runtime/grants.ts";
import { inMemoryMcp, type McpServerView } from "../../../../apps/sypi/src/runtime/mcp.ts";
import {
  inMemorySkills,
  type SkillEntry,
} from "../../../../apps/sypi/src/runtime/skill-settings.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { lateRuntime } from "../testing/late-session.ts";
import { mountFeature } from "./testing.tsx";
import { eventually } from "../../../helpers/eventually.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0).toReversed()) await undo();
});

const FILE: GrantRecord = {
  schemaVersion: 1,
  profileId: "main",
  scope: { kind: "workspace", workspaceId: "workspace" },
  status: "active",
  revision: 1,
  createdByConsentId: "consent",
  createdAt: "2026-10-22",
  id: "grant-1",
  family: "file",
  selector: { family: "file", operations: ["read"], resource: { kind: "exact", path: "src/note" } },
  source: "manual",
};
const SERVER: McpServerView = {
  id: "keyed",
  name: "Keyed",
  enabled: true,
  scope: "global",
  transport: { kind: "stdio", command: "/opt/keyed", argv: [], env: [] },
  hasSecret: false,
  envSet: [],
  status: "disconnected",
  tools: [],
};
const SKILL: SkillEntry = {
  id: "review",
  name: "Review",
  description: "Review a change",
  path: "/home/.agents/skills/review/SKILL.md",
  scope: "global",
  enabled: true,
};

/** The shipped late features over a session whose runtime attaches when the test says so. */
function lateApp(connectOnly = false, servers = [SERVER]) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-late-attach-"));
  const home = join(root, "home");
  const workspace = join(root, "work");
  mkdirSync(join(home, "config"), { recursive: true, mode: 0o700 });
  mkdirSync(join(workspace, ".sypi"), { recursive: true, mode: 0o700 });
  const settings = new Settings({ registry: SETTINGS, home, workspace, pollMs: 50 });
  cleanups.push(() => {
    settings.close();
    rmSync(root, { recursive: true, force: true });
  });
  const runtime = lateRuntime(
    workspace,
    {},
    {
      mcp: inMemoryMcp(servers),
      skills: () => inMemorySkills([SKILL]),
      admin: {
        ...lateRuntime(workspace).real.admin,
        grants: inMemoryGrants({ profile: "main", grants: [FILE] }),
      },
    },
  );
  const features = lateFeatures({
    settings,
    catalog: buildCatalog(builtinThemes()),
    home,
    session: runtime.switched,
    control: runtime.switched.control,
    effortOnce: createEffortOnce(),
    config: createStore(configFrom(settings, home)),
    profiles: () => [],
    args: { stateDirectory: join(root, "state"), connectOnly },
  });
  const feature = (id: string) => {
    const found = features.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error(`no ${id} feature`);
    return found;
  };
  return { runtime, feature };
}

/** A server a bundle added, whose bundle this client's settings do not know. */
const BUNDLE_SERVER: McpServerView = { ...SERVER, id: "bundle-0123456789ab-files" };

it.each([
  { runtime: "its own", connectOnly: false, kept: [] },
  { runtime: "someone else's", connectOnly: true, kept: [BUNDLE_SERVER.id] },
])(
  "on $runtime runtime, attached before the features are in, unknown bundle servers left: $kept",
  async ({ connectOnly, kept }) => {
    const { runtime, feature } = lateApp(connectOnly, [BUNDLE_SERVER]);
    await runtime.attach();
    const m = await mountFeature(feature("plugin-bundles"), [], { columns: 80, rows: 20 });
    cleanups.push(() => m.view.unmount());
    await m.settle();
    const listed = await runtime.switched.mcp.list();
    expect(listed.ok && listed.servers.map((server) => server.id)).toEqual(kept);
  },
);

describe("late features and a runtime that attaches after the screen is up", () => {
  it.each([
    { id: "grants", open: GRANTS_OPEN, shows: "read files exact src/note" },
    { id: "mcp", open: MCP_OPEN, shows: "Keyed" },
    { id: "skills", open: SKILLS_OPEN, shows: "Review a change" },
  ])("$id reads its list again from the runtime that attached", async ({ id, open, shows }) => {
    const { runtime, feature } = lateApp();
    const m = await mountFeature(feature(id), ["palette"], { columns: 110, rows: 60 });
    cleanups.push(() => m.view.unmount());
    await m.actions.run(open);
    await m.settle();
    expect(m.view.frame()).not.toContain(shows);
    await runtime.attach();
    await eventually(async () => expect((await m.settle(), m.view.frame())).toContain(shows));
  });
});

it("tells once of a run this window sent that ended in a session it does not show", async () => {
  const { runtime, feature } = lateApp();
  // The master switch keeps the desktop and terminal quiet; every raised notice is still heard.
  const m = await mountFeature(feature("notifications"), [], {
    settings: { notifications: { enabled: false } },
  });
  cleanups.push(() => m.view.unmount());
  const heard: Notice[] = [];
  cleanups.push(observeNotices(m.app, (notice) => void heard.push(notice)));
  runtime.switched.queue.outside.set({
    ended: [{ runId: "run-1", sessionId: "elsewhere", state: "failed", ranMs: 60_000 }],
    approvalSessions: {},
  });
  expect(heard.map((n) => [n.event, n.sessionId])).toEqual([["error", "elsewhere"]]);
});
