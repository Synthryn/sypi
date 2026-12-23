import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  createFolderPermission,
  type FolderPermissionRequest,
} from "../../../../packages/runtime/src/plugins/folder-permission.ts";
import { parseManifest } from "../../../../packages/runtime/src/plugins/manifest-parse.ts";
import {
  createAuthority,
  selector,
} from "../../../../packages/runtime/src/plugins/runtime-authority.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { eventually } from "../../../helpers/eventually.ts";

const manifest = parseManifest(
  JSON.parse(
    readFileSync(
      new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
      "utf8",
    ),
  ),
);
const version = (digit: string) => ({ manifest, sha256: `sha256:${digit.repeat(64)}` });
const [a, b] = ["/folders/a", "/folders/b"];

type Answer = "allow" | "deny" | undefined;

/**
 * A folder-permission gate over a real grant journal, with `review` granted in folder A alone; the
 * person's prompt is recorded and answered by the test.
 */
async function keptToA(
  check: (ctx: {
    gate: ReturnType<typeof createFolderPermission>;
    asked: { request: FolderPermissionRequest; settle(answer: Answer): void }[];
    grantsInB: () => Promise<string[]>;
    revokeInB: () => Promise<void>;
    keep: (review: ReturnType<typeof version>) => Promise<void>;
  }) => Promise<void>,
) {
  const state = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-folder-gate-")));
  const journal = await openJournal(join(state, "journal.sqlite"));
  const authority = createAuthority(state);
  const asked: { request: FolderPermissionRequest; settle(answer: Answer): void }[] = [];
  const grantsInB = async () =>
    (await journal.grants.read("profile")).grants.filter(
      (grant) => grant.status === "active" && grant.scope.kind !== "workspace",
    );
  const keep = async (review: ReturnType<typeof version>) => {
    const now = await journal.grants.read("profile");
    const consentId = randomUUID();
    await journal.grants.approve(
      review.manifest.requestedCapabilities.map((capability) => ({
        approvalId: randomUUID(),
        consentId,
        profileId: "profile",
        workspaceId: a,
        incarnation: now.incarnation,
        expectedEpoch: now.epoch,
        userOrigin: "user",
        executionId: consentId,
        configRevision: "config",
        operationDigest: review.sha256,
        riskRevision: review.sha256,
        scope: { kind: "workspace", workspaceId: a },
        selector: selector(
          review.manifest.identity.origin,
          review.manifest.identity.id,
          review.sha256,
          capability,
        ),
        grantId: randomUUID(),
        highRiskConfirmed: true,
      })),
      new Date().toISOString(),
    );
  };
  try {
    await check({
      gate: createFolderPermission({
        authority: authority.authority,
        answered: authority.answered,
        grants: journal.grants,
        ask: (request) =>
          new Promise<Answer>((settle) => {
            asked.push({ request, settle });
          }),
        configRevision: () => "config",
        allowed: async () => undefined,
      }),
      asked,
      grantsInB: async () => (await grantsInB()).map((grant) => grant.id),
      revokeInB: async () => {
        for (const grant of await grantsInB()) {
          const now = await journal.grants.read("profile");
          await journal.grants.revoke({
            profileId: "profile",
            incarnation: now.incarnation,
            expectedEpoch: now.epoch,
            grantId: grant.id,
            expectedRevision: grant.revision,
            revokedAt: new Date().toISOString(),
          });
        }
      },
      keep,
    });
  } finally {
    authority.close();
    await journal.close();
    rmSync(state, { recursive: true, force: true });
  }
}

it("asks once however often the plugin is looked at while its question is open", async () => {
  await keptToA(async ({ gate: folders, asked, keep }) => {
    const v1 = version("1");
    await keep(v1);
    for (let look = 0; look < 5; look++) expect(folders.awaits(v1, b, "profile")).toBe(true);
    expect(asked.map(({ request }) => request.grantedFolder)).toEqual([a]);
    // Its own folder never asks.
    expect(folders.awaits(v1, a, "profile")).toBe(false);
    expect(asked).toHaveLength(1);
  });
}, 30000);

it("a question closed unanswered stores nothing and the next look asks again, once", async () => {
  await keptToA(async ({ gate: folders, asked, grantsInB, keep }) => {
    const v1 = version("1");
    await keep(v1);
    folders.awaits(v1, b, "profile");
    expect(asked).toHaveLength(1);
    // Closed without an answer, as when its window closes.
    asked[0]?.settle(undefined);
    // The plugin stays held back, and the next look asks again.
    await eventually(() => {
      expect(folders.awaits(v1, b, "profile")).toBe(true);
      expect(asked).toHaveLength(2);
    });
    folders.awaits(v1, b, "profile");
    expect(folders.status(v1, b, "profile")).toEqual({ folder: a, refused: false });
    expect(await grantsInB()).toEqual([]);
    expect(asked).toHaveLength(2);
  });
}, 30000);

it("a refusal is tied to the plugin version: another version kept to A asks B afresh", async () => {
  await keptToA(async ({ gate: folders, asked, keep }) => {
    const v1 = version("1");
    await keep(v1);
    folders.awaits(v1, b, "profile");
    expect(asked).toHaveLength(1);
    asked[0]?.settle("deny");
    await eventually(() =>
      expect(folders.status(v1, b, "profile")).toEqual({ folder: a, refused: true }),
    );
    expect(folders.awaits(v1, b, "profile")).toBe(true);
    expect(asked).toHaveLength(1);
    const v2 = version("2");
    await keep(v2);
    expect(folders.status(v2, b, "profile")).toEqual({ folder: a, refused: false });
    expect(folders.awaits(v2, b, "profile")).toBe(true);
    expect(asked.map(({ request }) => request.digest)).toEqual([v1.sha256, v2.sha256]);
  });
}, 30000);

it("an allow whose every-folder grant is revoked later lets the plugin start without asking again", async () => {
  await keptToA(async ({ gate: folders, asked, grantsInB, revokeInB, keep }) => {
    const v1 = version("1");
    await keep(v1);
    folders.awaits(v1, b, "profile");
    asked[0]?.settle("allow");
    await eventually(async () => expect(await grantsInB()).not.toEqual([]));
    await revokeInB();
    expect(await grantsInB()).toEqual([]);
    // Nothing holds it back: it starts and its calls are refused as any revoked plugin's are.
    expect(folders.awaits(v1, b, "profile")).toBe(false);
    expect(folders.status(v1, b, "profile")).toBeUndefined();
    expect(asked).toHaveLength(1);
  });
}, 30000);
