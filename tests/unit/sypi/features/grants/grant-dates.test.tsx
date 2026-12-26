import { expect, it } from "vitest";
import { GRANTS_OPEN, grantsFeature } from "../../../../../apps/sypi/src/features/grants/index.tsx";
import { inMemoryGrants, type GrantRecord } from "../../../../../apps/sypi/src/runtime/grants.ts";
import { mountFeature } from "../testing.tsx";
import { toolSwitches } from "./switches.ts";

const ending = (name: string, expiresAt: string): GrantRecord => ({
  schemaVersion: 1,
  id: `grant-${name}`,
  profileId: "main",
  family: "command",
  scope: { kind: "all-workspaces" },
  selector: {
    family: "command",
    executable: `/usr/bin/${name}`,
    cwd: { kind: "exact", path: "." },
    environmentDigest: "d",
    mode: "program-in-folder",
  },
  status: "active",
  revision: 1,
  createdByConsentId: "consent",
  createdAt: "2026-10-22T09:00:00.000Z",
  expiresAt,
});

it("says when a grant was saved and ends, and calls one past its end expired", async () => {
  const source = inMemoryGrants({
    profile: "main",
    grants: [ending("old", "2026-11-21T09:00:00.000Z"), ending("new", "9999-01-02T09:00:00.000Z")],
  });
  const m = await mountFeature(
    grantsFeature({ source, tools: toolSwitches().tools }),
    ["palette"],
    { columns: 110, rows: 70 },
  );
  try {
    await m.actions.run(GRANTS_OPEN);
    await m.settle();
    const frame = m.view.frame();
    const rows = frame.split("\n");
    expect(rows.find((row) => row.includes("run /usr/bin/old"))).toContain("expired");
    expect(rows.find((row) => row.includes("run /usr/bin/new"))).toContain("active");
    expect(frame).toContain("saved 2026-10-22");
    expect(frame).toContain("until 2026-11-21");
    expect(frame).toContain("until 9999-01-02");
  } finally {
    await m.view.unmount();
  }
});
