import { randomUUID } from "node:crypto";
import {
  type AuthoritySnapshot,
  type ConsentChoice,
  type ConsentOffer,
  type GrantStore,
  matchesGrant,
} from "../permissions/grants.ts";
import type { GraphRevision } from "./install-receipts.ts";
import { selector } from "./runtime-authority.ts";

type Review = GraphRevision["packages"][number]["review"];

/** A plugin granted in another folder that waits for the person before it starts in this one. */
export interface FolderPermissionRequest {
  readonly profileId: string;
  readonly folderIdentity: string;
  readonly origin: string;
  readonly packageId: string;
  /** How people read the plugin's name. */
  readonly name: string;
  readonly digest: string;
  readonly capabilities: readonly string[];
  /** The folder the plugin has permission in. */
  readonly grantedFolder: string;
}

/**
 * Asks the person in the newest window of the request's folder and settles once the prompt closes:
 * the answer, or undefined when nobody answered (no window there, closed, timed out).
 */
export type AskFolderPermission = (
  request: FolderPermissionRequest,
) => Promise<"allow" | "deny" | undefined>;

/**
 * The approval id of the one "already asked" record per plugin version and profile, an allow or a
 * refusal. It is keyed to the digest, so an update (which writes permission for every folder)
 * never inherits an older answer.
 */
const askedId = (
  request: Pick<FolderPermissionRequest, "profileId" | "origin" | "packageId" | "digest">,
) =>
  `folder-permission:${JSON.stringify([request.profileId, request.origin, request.packageId, request.digest])}`;

export function createFolderPermission(input: {
  readonly authority: (profileId: string) => AuthoritySnapshot;
  readonly answered: (approvalId: string) => ConsentChoice | undefined;
  readonly grants: GrantStore | undefined;
  readonly ask: AskFolderPermission | undefined;
  readonly configRevision: (folderIdentity: string, profileId: string) => string | undefined;
  /** Runs after an "allow" so the plugin starts without waiting for another window event. */
  readonly allowed: () => Promise<void>;
}) {
  const asking = new Set<string>();
  // A refresh evaluates the gate at several sites per package, folder and profile; one journal read
  // per profile and answer serves the whole synchronous pass.
  let pass:
    | {
        snapshots: Map<string, AuthoritySnapshot>;
        answers: Map<string, ConsentChoice | undefined>;
      }
    | undefined;
  const current = () => {
    if (!pass) {
      pass = { snapshots: new Map(), answers: new Map() };
      queueMicrotask(() => {
        pass = undefined;
      });
    }
    return pass;
  };
  const snapshotOf = (profileId: string) => {
    const { snapshots } = current();
    let snapshot = snapshots.get(profileId);
    if (!snapshot) snapshots.set(profileId, (snapshot = input.authority(profileId)));
    return snapshot;
  };
  const answerOf = (approvalId: string) => {
    const { answers } = current();
    if (!answers.has(approvalId)) answers.set(approvalId, input.answered(approvalId));
    return answers.get(approvalId);
  };

  /** Stores the person's answer for every folder: allow grants, deny keeps a refusal receipt. */
  const record = async (request: FolderPermissionRequest, choice: "allow" | "deny") => {
    const { grants } = input;
    if (!grants) throw new Error("grant store unavailable");
    const configRevision = input.configRevision(request.folderIdentity, request.profileId);
    if (!configRevision) throw new Error("profile unavailable in this folder");
    const snapshot = await grants.read(request.profileId);
    const consentId = randomUUID();
    // The first answer carries the "already asked" id, so it is found again by digest; a later
    // allow from the Plugins page (after a refusal) is a new offer.
    const first = answerOf(askedId(request)) === undefined;
    const offers = request.capabilities.map(
      (capability, index): ConsentOffer => ({
        approvalId: index || !first ? randomUUID() : askedId(request),
        consentId,
        profileId: request.profileId,
        workspaceId: request.folderIdentity,
        incarnation: snapshot.incarnation,
        expectedEpoch: snapshot.epoch,
        userOrigin: "private-local-user",
        executionId: consentId,
        configRevision,
        operationDigest: request.digest,
        riskRevision: request.digest,
        scope: { kind: "all-workspaces" },
        selector: selector(request.origin, request.packageId, request.digest, capability),
        grantId: randomUUID(),
        highRiskConfirmed: true,
      }),
    );
    const createdAt = new Date().toISOString();
    if (choice === "allow") {
      await grants.approve(offers, createdAt);
      await input.allowed();
      return;
    }
    const [refusal] = offers;
    if (!refusal) return;
    await grants.offer(refusal);
    await grants.resolve(refusal, "deny", createdAt);
  };

  const ask = async (
    prompt: AskFolderPermission,
    key: string,
    request: FolderPermissionRequest,
  ) => {
    asking.add(key);
    try {
      const choice = await prompt(request);
      if (choice) await record(request, choice);
    } finally {
      asking.delete(key);
    }
  };

  /**
   * The question a plugin granted only in another folder puts before starting in this one, with the
   * person's earlier answer; undefined when it may start (granted here or for every folder) or is
   * granted nowhere (refused as today).
   */
  const question = (review: Review, folderIdentity: string, profileId: string) => {
    const { manifest } = review;
    const capabilities = manifest.requestedCapabilities;
    if (manifest.permissionMode === "inherit-profile" || !capabilities.length) return undefined;
    const { origin, id: packageId } = manifest.identity;
    const operations = capabilities.map((capability) =>
      selector(origin, packageId, review.sha256, capability),
    );
    const { grants } = snapshotOf(profileId);
    const grantedIn = (folder: string) =>
      grants.some((grant) =>
        operations.some((operation) => matchesGrant(grant, profileId, folder, operation)),
      );
    if (grantedIn(folderIdentity)) return undefined;
    const elsewhere = grants.find((grant) => {
      const { scope } = grant;
      return (
        scope.kind === "workspace" &&
        operations.some((operation) => matchesGrant(grant, profileId, scope.workspaceId, operation))
      );
    })?.scope;
    if (elsewhere?.kind !== "workspace") return undefined;
    const request: FolderPermissionRequest = {
      profileId,
      folderIdentity,
      origin,
      packageId,
      name: manifest.displayName ?? packageId,
      digest: review.sha256,
      capabilities,
      grantedFolder: elsewhere.workspaceId,
    };
    const answer = answerOf(askedId(request));
    // An allow whose grant was revoked later starts and is refused as any revoked plugin is.
    if (answer && answer !== "deny") return undefined;
    return { request, refused: answer === "deny" };
  };

  return {
    /**
     * What holds the plugin back here: the folder it has permission in and whether the person
     * refused; undefined when nothing does.
     */
    status(review: Review, folderIdentity: string, profileId: string) {
      const held = question(review, folderIdentity, profileId);
      return held && { folder: held.request.grantedFolder, refused: held.refused };
    },
    /** Answers for every folder, as from the prompt; false when nothing held the plugin back. */
    async answer(
      review: Review,
      folderIdentity: string,
      profileId: string,
      choice: "allow" | "deny",
    ) {
      const held = question(review, folderIdentity, profileId);
      if (!held) return false;
      await record(held.request, choice);
      return true;
    },
    /**
     * True while the plugin may not start in this folder: the person has not answered yet (the
     * first evaluation asks the folder's newest window) or refused.
     */
    awaits(review: Review, folderIdentity: string, profileId: string): boolean {
      const held = question(review, folderIdentity, profileId);
      if (!held) return false;
      const key = askedId(held.request);
      // A failed store (the profile left this folder meanwhile) leaves the question open; the next
      // evaluation asks again.
      if (!held.refused && input.ask && !asking.has(key))
        ask(input.ask, key, held.request).catch(() => undefined);
      return true;
    },
  };
}
