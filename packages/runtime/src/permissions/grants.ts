import { isRecord, oneOf } from "../../../protocol/src/value-guards.ts";
import { programName, runsWindows } from "../commands/command-platform.ts";
import { namesInterpreter } from "../commands/compound-command.ts";
import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { DatabaseSync } from "node:sqlite";

export type GrantScope = { kind: "workspace"; workspaceId: string } | { kind: "all-workspaces" };
type PathSelector = { kind: "exact" | "glob"; path: string };
type ArgumentConstraint =
  | { kind: "literal"; value: string }
  | { kind: "enum"; values: readonly string[] }
  | { kind: "workspace-path"; pattern: PathSelector };
export type McpContextGrantSelector = {
  readonly family: "mcp-context";
  readonly serverIdentity: string;
  readonly operation: "resource.read" | "prompt.get";
  readonly target: string;
  readonly protocolVersion: string;
  readonly declarationBinding: string;
  readonly argumentsDigest: string;
};

export type GrantSelector =
  | { family: "file"; operations: readonly ("read" | "write" | "edit")[]; resource: PathSelector }
  | {
      family: "command";
      executable: string;
      cwd: PathSelector;
      environmentDigest: string;
      mode: "exact";
      argv: readonly string[];
    }
  | {
      family: "command";
      executable: string;
      cwd: PathSelector;
      environmentDigest: string;
      mode: "positions";
      argv: readonly ArgumentConstraint[];
    }
  | {
      family: "command";
      executable: string;
      cwd: PathSelector;
      environmentDigest: string;
      mode: "program-in-folder";
    }
  | {
      family: "plugin";
      origin: string;
      packageId: string;
      digest: string;
      capability: string;
      namespace: string;
      targetId: string;
      destinationId: string;
      revision: string;
    }
  | {
      family: "mcp";
      serverIdentity: string;
      tool: string;
      schemaBinding: string;
      argumentsDigest: string;
    }
  | McpContextGrantSelector;
export type GrantOperation =
  | { family: "file"; operation: "read" | "write" | "edit"; path: string }
  | {
      family: "command";
      executable: string;
      cwd: string;
      environmentDigest: string;
      argv: readonly string[];
    }
  | Extract<GrantSelector, { family: "plugin" | "mcp" | "mcp-context" }>;
export interface GrantRecord {
  id: string;
  schemaVersion: 1;
  profileId: string;
  scope: GrantScope;
  family: GrantSelector["family"];
  selector: GrantSelector;
  status: "active" | "revoked";
  revision: number;
  createdByConsentId: string;
  createdAt: string;
  /** From this time on the grant no longer applies, so the command asks again. */
  expiresAt?: string;
  source?: "manual" | "starter" | "legacy-migrated";
  revokedAt?: string;
}
export interface ConsentOffer {
  approvalId: string;
  consentId: string;
  profileId: string;
  workspaceId: string;
  incarnation: string;
  expectedEpoch: number;
  userOrigin: string;
  executionId: string;
  configRevision: string;
  operationDigest: string;
  riskRevision: string;
  scope: GrantScope;
  selector: GrantSelector;
  grantId: string;
  highRiskConfirmed: boolean;
}
export type ConsentChoice = "deny" | "once" | "workspace" | "all-workspaces";
export interface ConsentReceipt {
  offer: ConsentOffer;
  choice: ConsentChoice;
  createdAt: string;
  epoch: number;
  grant?: GrantRecord;
}
export interface AuthoritySnapshot {
  incarnation: string;
  epoch: number;
  grants: GrantRecord[];
  legacySources: LegacyCommandSource[];
  commandApprovalMode?: "always-ask" | "auto-approve" | "approve-all";
}
interface LegacyCommandSource {
  sourceId: string;
  executable: string;
  directory: string;
  requireUserApproval: boolean;
  status: "configured" | "revoked" | "migrated";
}
export type GrantStoreCommand =
  | { kind: "read"; profileId: string }
  | { kind: "offer"; offer: ConsentOffer }
  | { kind: "resolve"; offer: ConsentOffer; choice: ConsentChoice; createdAt: string }
  | {
      kind: "revoke";
      profileId: string;
      incarnation: string;
      expectedEpoch: number;
      grantId: string;
      expectedRevision: number;
      revokedAt: string;
    }
  | { kind: "legacy"; profileId: string; source: LegacyCommandSource }
  | { kind: "mode"; profileId: string; mode: NonNullable<AuthoritySnapshot["commandApprovalMode"]> }
  | {
      kind: "migrate";
      legacyProfileId: string;
      sourceId: string;
      offer: ConsentOffer;
      choice: "workspace" | "all-workspaces";
      createdAt: string;
    }
  | { kind: "starter"; offers: ConsentOffer[]; createdAt: string }
  | { kind: "approve"; offers: ConsentOffer[]; createdAt: string }
  | { kind: "withdraw-approval"; receipts: ConsentReceipt[]; revokedAt: string };
export interface GrantStore {
  read(profileId: string): Promise<AuthoritySnapshot>;
  approve(offers: ConsentOffer[], createdAt: string): Promise<ConsentReceipt[]>;
  withdrawApproval(receipts: ConsentReceipt[], revokedAt: string): Promise<void>;
  offer(offer: ConsentOffer): Promise<void>;
  resolve(offer: ConsentOffer, choice: ConsentChoice, createdAt: string): Promise<ConsentReceipt>;
  revoke(
    input: Omit<Extract<GrantStoreCommand, { kind: "revoke" }>, "kind">,
  ): Promise<AuthoritySnapshot>;
  recordLegacy(profileId: string, source: LegacyCommandSource): Promise<void>;
  setMode(
    profileId: string,
    mode: NonNullable<AuthoritySnapshot["commandApprovalMode"]>,
  ): Promise<void>;
  migrate(
    input: Omit<Extract<GrantStoreCommand, { kind: "migrate" }>, "kind">,
  ): Promise<ConsentReceipt>;
  starter(offers: ConsentOffer[], createdAt: string): Promise<ConsentReceipt[]>;
}
function check(condition: unknown): asserts condition {
  if (!condition) throw new TypeError("invalid grant authority record");
}
function text(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0")
  );
}
function keys(value: object, names: string[]) {
  check(
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name)),
  );
}
function path(value: string, glob = false, root = false) {
  check(
    typeof value === "string" &&
      value.length <= 1024 &&
      ((root && value === ".") ||
        (value.length > 0 &&
          value
            .split("/")
            .every((segment) => segment !== "" && segment !== "." && segment !== ".."))),
  );
  check(!/[\\:]/u.test(value));
  for (const character of value) check(character.charCodeAt(0) >= 32);
  if (glob) {
    check(value.split("/").every((segment) => !segment.includes("**") || segment === "**"));
    check(!/[[\]{}]/u.test(value));
  }
}
function pathSelector(value: PathSelector, root = false) {
  keys(value, ["kind", "path"]);
  check(value.kind === "exact" || value.kind === "glob");
  path(value.path, value.kind === "glob", root);
}
/** A drive (`C:\`) or a share (`\\server\share\`), but not a device path such as `\\?\`. */
const WINDOWS_ROOT = /^(?:[A-Za-z]:|\\\\[^\\/?.][^\\/]*\\[^\\/]+)\\/u;

/** Whether `program` is absolute and spelled the one way this machine's resolved paths are. */
function canonicalExecutable(program: string): boolean {
  const windows = runsWindows();
  const root = windows
    ? WINDOWS_ROOT.exec(program)?.[0]
    : program.startsWith("/")
      ? "/"
      : undefined;
  if (root === undefined) return false;
  const rest = program.slice(root.length);
  return (
    !rest.includes(windows ? "/" : "\\") &&
    rest.split(windows ? "\\" : "/").every((part) => part && part !== "." && part !== "..")
  );
}
export function validateGrantSelector(
  value: unknown,
  scopeValue: unknown,
): asserts value is GrantSelector {
  check(
    value !== null &&
      typeof value === "object" &&
      scopeValue !== null &&
      typeof scopeValue === "object",
  );
  // The shape checks below are the validation; the types only name the fields they read.
  const selector = value as GrantSelector;
  const scope = scopeValue as GrantScope;
  if (scope.kind === "workspace") {
    keys(scope, ["kind", "workspaceId"]);
    check(text(scope.workspaceId));
  } else {
    keys(scope, ["kind"]);
    check(scope.kind === "all-workspaces");
  }
  switch (selector.family) {
    case "file":
      keys(selector, ["family", "operations", "resource"]);
      check(
        Array.isArray(selector.operations) &&
          selector.operations.length > 0 &&
          selector.operations.length <= 3 &&
          new Set(selector.operations).size === selector.operations.length &&
          selector.operations.every((op) => ["read", "write", "edit"].includes(op)),
      );
      // Reading the workspace root itself (a listing of ".") is an exact resource like any other.
      pathSelector(selector.resource, selector.resource.kind === "exact");
      if (scope.kind === "all-workspaces") check(selector.resource.kind === "exact");
      break;
    case "command": {
      const common = ["family", "executable", "cwd", "environmentDigest", "mode"];
      check(text(selector.executable) && canonicalExecutable(selector.executable));
      check(text(selector.environmentDigest));
      pathSelector(selector.cwd, true);
      if (selector.mode === "program-in-folder") keys(selector, common);
      else {
        keys(selector, [...common, "argv"]);
        check(Array.isArray(selector.argv) && selector.argv.length <= 256);
        if (selector.mode === "exact")
          check(selector.argv.every((arg) => typeof arg === "string" && !arg.includes("\0")));
        else {
          check(selector.mode === "positions");
          for (const arg of selector.argv) {
            if (arg.kind === "literal") {
              keys(arg, ["kind", "value"]);
              check(typeof arg.value === "string" && !arg.value.includes("\0"));
            } else if (arg.kind === "enum") {
              keys(arg, ["kind", "values"]);
              check(
                Array.isArray(arg.values) &&
                  arg.values.length > 0 &&
                  arg.values.length <= 64 &&
                  arg.values.every(text),
              );
            } else {
              keys(arg, ["kind", "pattern"]);
              check(arg.kind === "workspace-path");
              pathSelector(arg.pattern);
            }
          }
        }
      }
      if (scope.kind === "all-workspaces")
        check(selector.mode === "exact" && selector.cwd.kind === "exact");
      break;
    }
    case "plugin":
      keys(selector, [
        "family",
        "origin",
        "packageId",
        "digest",
        "capability",
        "namespace",
        "targetId",
        "destinationId",
        "revision",
      ]);
      check(Object.values(selector).every(text));
      break;
    case "mcp-context":
      keys(selector, [
        "family",
        "serverIdentity",
        "operation",
        "target",
        "protocolVersion",
        "declarationBinding",
        "argumentsDigest",
      ]);
      check(Object.values(selector).every(text));
      check(selector.operation === "resource.read" || selector.operation === "prompt.get");
      check(/^[a-f0-9]{64}$/u.test(selector.declarationBinding));
      check(/^[a-f0-9]{64}$/u.test(selector.argumentsDigest));
      break;
    case "mcp":
      keys(selector, ["family", "serverIdentity", "tool", "schemaBinding", "argumentsDigest"]);
      check(Object.values(selector).every(text));
      break;
    default:
      check(false);
  }
}
function pathMatches(selector: PathSelector, value: string, root = false): boolean {
  try {
    path(value, false, root);
  } catch {
    return false;
  }
  if (selector.kind === "exact") return selector.path === value;
  const pattern = selector.path.split("/");
  const parts = value.split("/");
  // Bounded dynamic programming avoids exponential backtracking on repeated ** segments.
  let previous = Array<boolean>(parts.length + 1).fill(false);
  previous[0] = true;
  for (const segment of pattern) {
    const next = Array<boolean>(parts.length + 1).fill(false);
    if (segment === "**") {
      next[0] = previous[0] === true;
      for (let i = 1; i <= parts.length; i++)
        next[i] = previous[i] === true || next[i - 1] === true;
    } else {
      const expression = new RegExp(
        `^${segment
          .replace(/[.+^$()|\\]/gu, "\\$&")
          .replaceAll("*", "[^/]*")
          .replaceAll("?", "[^/]")}$`,
        "u",
      );
      for (let i = 1; i <= parts.length; i++) {
        const part = parts[i - 1];
        next[i] = previous[i - 1] === true && part !== undefined && expression.test(part);
      }
    }
    previous = next;
  }
  return previous[parts.length] === true;
}
/** Programs that only read the files they are given; only these take a "positions" grant. */
const DATA_READERS = new Set(
  "cat head tail wc ls stat du grep diff cmp cksum md5sum sha1sum sha256sum shasum nl od strings jq".split(
    " ",
  ),
);
export function readsDataOnly(executable: string): boolean {
  return DATA_READERS.has(programName(executable));
}
/** How long a saved "any arguments" command grant applies. */
const BROAD_GRANT_MS = 30 * 24 * 60 * 60 * 1000;
export function matchesGrant(
  grant: GrantRecord,
  profileId: string,
  workspaceId: string,
  operation: GrantOperation,
): boolean {
  try {
    validateGrantSelector(grant.selector, grant.scope);
    if (
      grant.schemaVersion !== 1 ||
      grant.status !== "active" ||
      (grant.expiresAt !== undefined && !(Date.now() < Date.parse(grant.expiresAt))) ||
      grant.profileId !== profileId ||
      grant.family !== operation.family ||
      grant.selector.family !== operation.family ||
      (grant.scope.kind === "workspace" && grant.scope.workspaceId !== workspaceId)
    )
      return false;
    const selector = grant.selector;
    if (selector.family === "file" && operation.family === "file")
      return (
        selector.operations.includes(operation.operation) &&
        pathMatches(selector.resource, operation.path, selector.resource.kind === "exact")
      );
    if (selector.family === "command" && operation.family === "command") {
      if (
        selector.executable !== operation.executable ||
        selector.environmentDigest !== operation.environmentDigest ||
        !pathMatches(selector.cwd, operation.cwd, true)
      )
        return false;
      if (selector.mode === "program-in-folder")
        return operation.argv.every((arg) => typeof arg === "string" && !arg.includes("\0"));
      if (selector.argv.length !== operation.argv.length) return false;
      if (selector.mode === "exact") return isDeepStrictEqual(selector.argv, operation.argv);
      // A pattern over what a shell, interpreter or writing program is given would admit any effect.
      if (
        !readsDataOnly(operation.executable) ||
        namesInterpreter(operation.executable, operation.argv)
      )
        return false;
      return selector.argv.every((arg, i) => {
        const value = operation.argv[i];
        return (
          value !== undefined &&
          (arg.kind === "literal"
            ? arg.value === value
            : arg.kind === "enum"
              ? arg.values.includes(value)
              : pathMatches(arg.pattern, value))
        );
      });
    }
    return isDeepStrictEqual(selector, operation);
  } catch {
    return false;
  }
}
export const GRANT_SETTINGS_TABLE = "authority_settings_v5";
export function createGrantSettingsSchema(database: DatabaseSync): void {
  database.exec(
    `CREATE TABLE ${GRANT_SETTINGS_TABLE} (profile_id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('always-ask','auto-approve','approve-all'))) STRICT`,
  );
}
export const GRANT_TABLES = [
  "authority_meta_v4",
  "authority_profiles_v4",
  "authority_grants_v4",
  "authority_pending_v4",
  "authority_consents_v4",
  "authority_legacy_v4",
] as const;
export function createGrantSchema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE authority_meta_v4 (incarnation TEXT PRIMARY KEY) STRICT;
    CREATE TABLE authority_profiles_v4 (profile_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL CHECK(epoch >= 0)) STRICT;
    CREATE TABLE authority_grants_v4 (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, record_json TEXT NOT NULL) STRICT;
    CREATE TABLE authority_pending_v4 (approval_id TEXT PRIMARY KEY, offer_json TEXT NOT NULL) STRICT;
    CREATE TABLE authority_consents_v4 (approval_id TEXT PRIMARY KEY, receipt_json TEXT NOT NULL) STRICT;
    CREATE TABLE authority_legacy_v4 (profile_id TEXT NOT NULL, source_id TEXT NOT NULL, source_json TEXT NOT NULL, PRIMARY KEY(profile_id, source_id)) STRICT;
  `);
  database.prepare("INSERT INTO authority_meta_v4 VALUES (?)").run(randomUUID());
}
function conflict(): never {
  const error = new Error("grant authority conflict; fresh admission required");
  error.name = "JournalConflictError";
  throw error;
}
/** The parsed JSON of a stored column; a damaged column names itself instead of acting as a record. */
function jsonColumn(value: unknown, column: string): unknown {
  check(typeof value === "string");
  try {
    return JSON.parse(value);
  } catch {
    throw new TypeError(`invalid grant authority record: ${column} is not valid JSON`);
  }
}
function checkGrantRecord(record: unknown, profileId: string): asserts record is GrantRecord {
  check(isRecord(record));
  validateGrantSelector(record["selector"], record["scope"]);
  record["source"] ??= "manual";
  check(oneOf(["manual", "starter", "legacy-migrated"], record["source"]));
  check(
    record["profileId"] === profileId &&
      record["schemaVersion"] === 1 &&
      record["family"] === record["selector"].family &&
      text(record["id"]) &&
      text(record["createdByConsentId"]) &&
      text(record["createdAt"]) &&
      (record["expiresAt"] === undefined || text(record["expiresAt"])) &&
      typeof record["revision"] === "number" &&
      Number.isSafeInteger(record["revision"]) &&
      record["revision"] > 0 &&
      ((record["status"] === "active" && record["revokedAt"] === undefined) ||
        (record["status"] === "revoked" && text(record["revokedAt"]))),
  );
}
function checkLegacySource(source: unknown): asserts source is LegacyCommandSource {
  check(
    isRecord(source) &&
      typeof source["sourceId"] === "string" &&
      typeof source["executable"] === "string" &&
      typeof source["directory"] === "string" &&
      typeof source["requireUserApproval"] === "boolean" &&
      oneOf(["configured", "revoked", "migrated"], source["status"]),
  );
}
/** The answer recorded for one offer, if the person gave one. */
export function recordedChoice(
  database: DatabaseSync,
  approvalId: string,
): ConsentChoice | undefined {
  const row = database
    .prepare("SELECT receipt_json FROM authority_consents_v4 WHERE approval_id = ?")
    .get(approvalId);
  if (!row) return undefined;
  const receipt = jsonColumn(row["receipt_json"], "receipt_json");
  checkReceipt(receipt);
  return receipt.choice;
}
function checkReceipt(receipt: unknown): asserts receipt is ConsentReceipt {
  check(isRecord(receipt));
  validateOffer(receipt["offer"]);
  check(
    oneOf(["deny", "once", "workspace", "all-workspaces"], receipt["choice"]) &&
      typeof receipt["createdAt"] === "string" &&
      typeof receipt["epoch"] === "number",
  );
  if (receipt["grant"] !== undefined)
    checkGrantRecord(receipt["grant"], receipt["offer"].profileId);
}
function snapshot(database: DatabaseSync, profileId: string): AuthoritySnapshot {
  check(text(profileId));
  const meta = database.prepare("SELECT incarnation FROM authority_meta_v4").all() as {
    incarnation: string;
  }[];
  const incarnation = meta[0]?.incarnation;
  check(meta.length === 1 && text(incarnation));
  const profile = database
    .prepare("SELECT epoch FROM authority_profiles_v4 WHERE profile_id = ?")
    .get(profileId) as { epoch: number } | undefined;
  check(profile === undefined || (Number.isSafeInteger(profile.epoch) && profile.epoch >= 0));
  const grants = database
    .prepare("SELECT record_json FROM authority_grants_v4 WHERE profile_id = ?")
    .all(profileId)
    .map((row) => {
      const record = jsonColumn(row["record_json"], "record_json");
      checkGrantRecord(record, profileId);
      return record;
    });
  check(grants.length === 0 || (profile !== undefined && profile.epoch > 0));
  const settings = database
    .prepare(`SELECT mode FROM ${GRANT_SETTINGS_TABLE} WHERE profile_id = ?`)
    .get(profileId) as { mode: NonNullable<AuthoritySnapshot["commandApprovalMode"]> } | undefined;
  return {
    incarnation,
    epoch: profile?.epoch ?? 0,
    grants,
    ...(settings ? { commandApprovalMode: settings.mode } : {}),
    legacySources: database
      .prepare("SELECT source_json FROM authority_legacy_v4 WHERE profile_id = ?")
      .all(profileId)
      .map((row) => {
        const source = jsonColumn(row["source_json"], "source_json");
        checkLegacySource(source);
        return source;
      }),
  };
}
function validateOffer(offer: unknown): asserts offer is ConsentOffer {
  check(isRecord(offer));
  keys(offer, [
    "approvalId",
    "consentId",
    "profileId",
    "workspaceId",
    "incarnation",
    "expectedEpoch",
    "userOrigin",
    "executionId",
    "configRevision",
    "operationDigest",
    "riskRevision",
    "scope",
    "selector",
    "grantId",
    "highRiskConfirmed",
  ]);
  for (const key of [
    "approvalId",
    "consentId",
    "profileId",
    "workspaceId",
    "incarnation",
    "userOrigin",
    "executionId",
    "configRevision",
    "operationDigest",
    "riskRevision",
    "grantId",
  ] as const)
    check(text(offer[key]));
  check(
    typeof offer["expectedEpoch"] === "number" &&
      Number.isSafeInteger(offer["expectedEpoch"]) &&
      offer["expectedEpoch"] >= 0 &&
      typeof offer["highRiskConfirmed"] === "boolean",
  );
  validateGrantSelector(offer["selector"], offer["scope"]);
  const scope = offer["scope"];
  check(isRecord(scope));
  if (scope["kind"] === "workspace") check(scope["workspaceId"] === offer["workspaceId"]);
  if (
    scope["kind"] === "all-workspaces" ||
    (offer["selector"].family === "command" && offer["selector"].mode !== "exact")
  )
    check(offer["highRiskConfirmed"]);
}
/** Records on a just-issued grant and its consent receipt where the grant came from. */
function markGrantSource(
  database: DatabaseSync,
  receipt: ConsentReceipt,
  source: "starter" | "legacy-migrated",
): void {
  check(receipt.grant);
  receipt.grant.source = source;
  database
    .prepare("UPDATE authority_grants_v4 SET record_json = ? WHERE id = ?")
    .run(JSON.stringify(receipt.grant), receipt.grant.id);
  database
    .prepare("UPDATE authority_consents_v4 SET receipt_json = ? WHERE approval_id = ?")
    .run(JSON.stringify(receipt), receipt.offer.approvalId);
}
/** Called only inside the owning journal worker transaction; never dispatches effects. */
export function applyGrantCommand(database: DatabaseSync, command: GrantStoreCommand): unknown {
  if (command.kind === "withdraw-approval") {
    for (const receipt of command.receipts) {
      const current = snapshot(database, receipt.offer.profileId);
      if (current.incarnation !== receipt.offer.incarnation) conflict();
      const grant = current.grants.find((item) => item.id === receipt.grant?.id);
      if (!grant || grant.status === "revoked") continue;
      if (!isDeepStrictEqual(grant, receipt.grant)) conflict();
      applyGrantCommand(database, {
        kind: "revoke",
        profileId: grant.profileId,
        incarnation: current.incarnation,
        expectedEpoch: current.epoch,
        grantId: grant.id,
        expectedRevision: grant.revision,
        revokedAt: command.revokedAt,
      });
    }
    return;
  }
  if (command.kind === "approve") {
    return command.offers.map((offer, index) => {
      const issued = { ...offer, expectedEpoch: offer.expectedEpoch + index };
      applyGrantCommand(database, { kind: "offer", offer: issued });
      return applyGrantCommand(database, {
        kind: "resolve",
        offer: issued,
        choice: offer.scope.kind,
        createdAt: command.createdAt,
      });
    });
  }
  if (command.kind === "starter") {
    return command.offers.map((offer, index) => {
      const issued = { ...offer, expectedEpoch: offer.expectedEpoch + index };
      applyGrantCommand(database, { kind: "offer", offer: issued });
      const receipt = applyGrantCommand(database, {
        kind: "resolve",
        offer: issued,
        choice: "workspace",
        createdAt: command.createdAt,
      }) as ConsentReceipt;
      markGrantSource(database, receipt, "starter");
      return receipt;
    });
  }
  if (command.kind === "mode") {
    check(
      text(command.profileId) &&
        ["always-ask", "auto-approve", "approve-all"].includes(command.mode),
    );
    database
      .prepare(
        `INSERT INTO ${GRANT_SETTINGS_TABLE} VALUES (?, ?) ON CONFLICT(profile_id) DO UPDATE SET mode = excluded.mode`,
      )
      .run(command.profileId, command.mode);
    return undefined;
  }
  if (command.kind === "migrate") {
    const source = snapshot(database, command.legacyProfileId).legacySources.find(
      (candidate) => candidate.sourceId === command.sourceId,
    );
    const selector = command.offer.selector;
    if (
      !source ||
      source.status !== "configured" ||
      selector.family !== "command" ||
      selector.executable !== source.executable ||
      (source.directory !== "." &&
        selector.cwd.path !== source.directory &&
        !selector.cwd.path.startsWith(`${source.directory}/`))
    )
      conflict();
    applyGrantCommand(database, { kind: "offer", offer: command.offer });
    const receipt = applyGrantCommand(database, { ...command, kind: "resolve" });
    markGrantSource(database, receipt as ConsentReceipt, "legacy-migrated");
    applyGrantCommand(database, {
      kind: "legacy",
      profileId: command.legacyProfileId,
      source: { ...source, status: "migrated" },
    });
    return receipt;
  }
  if (command.kind === "read") return snapshot(database, command.profileId);
  if (command.kind === "offer" || command.kind === "resolve") {
    const offer = command.offer;
    validateOffer(offer);
    const current = snapshot(database, offer.profileId);
    const existing = database
      .prepare("SELECT receipt_json FROM authority_consents_v4 WHERE approval_id = ?")
      .get(offer.approvalId);
    if (existing) {
      const receipt = jsonColumn(existing["receipt_json"], "receipt_json");
      checkReceipt(receipt);
      if (
        command.kind === "resolve" &&
        isDeepStrictEqual(receipt.offer, offer) &&
        receipt.choice === command.choice
      )
        return receipt;
      conflict();
    }
    if (current.incarnation !== offer.incarnation || current.epoch !== offer.expectedEpoch)
      conflict();
    const pending = database
      .prepare("SELECT offer_json FROM authority_pending_v4 WHERE approval_id = ?")
      .get(offer.approvalId);
    if (command.kind === "offer") {
      if (pending) {
        if (!isDeepStrictEqual(jsonColumn(pending["offer_json"], "offer_json"), offer)) conflict();
        return undefined;
      }
      database
        .prepare("INSERT INTO authority_pending_v4 VALUES (?, ?)")
        .run(offer.approvalId, JSON.stringify(offer));
      return undefined;
    }
    if (!pending || !isDeepStrictEqual(jsonColumn(pending["offer_json"], "offer_json"), offer))
      conflict();
    check(
      ["deny", "once", "workspace", "all-workspaces"].includes(command.choice) &&
        text(command.createdAt),
    );
    const persistent = command.choice === "workspace" || command.choice === "all-workspaces";
    if (persistent && command.choice !== offer.scope.kind) conflict();
    const epoch = current.epoch + (persistent ? 1 : 0);
    check(Number.isSafeInteger(epoch));
    const receipt: ConsentReceipt = {
      offer,
      choice: command.choice,
      createdAt: command.createdAt,
      epoch,
    };
    if (persistent) {
      const grant: GrantRecord = {
        id: offer.grantId,
        schemaVersion: 1,
        profileId: offer.profileId,
        scope: offer.scope,
        family: offer.selector.family,
        selector: offer.selector,
        status: "active",
        revision: 1,
        createdByConsentId: offer.consentId,
        createdAt: command.createdAt,
        source: "manual",
        // The broadest command grant (any arguments) is not kept for ever.
        ...(offer.selector.family === "command" && offer.selector.mode === "program-in-folder"
          ? { expiresAt: new Date(Date.parse(command.createdAt) + BROAD_GRANT_MS).toISOString() }
          : {}),
      };
      database
        .prepare("INSERT INTO authority_grants_v4 VALUES (?, ?, ?)")
        .run(grant.id, grant.profileId, JSON.stringify(grant));
      database
        .prepare(
          "INSERT INTO authority_profiles_v4 VALUES (?, ?) ON CONFLICT(profile_id) DO UPDATE SET epoch = excluded.epoch",
        )
        .run(offer.profileId, epoch);
      receipt.grant = grant;
    }
    database
      .prepare("INSERT INTO authority_consents_v4 VALUES (?, ?)")
      .run(offer.approvalId, JSON.stringify(receipt));
    database
      .prepare("DELETE FROM authority_pending_v4 WHERE approval_id = ?")
      .run(offer.approvalId);
    return receipt;
  }
  const current = snapshot(database, command.profileId);
  if (command.kind === "revoke") {
    check(text(command.revokedAt));
    if (current.incarnation !== command.incarnation || current.epoch !== command.expectedEpoch)
      conflict();
    const grant = current.grants.find((item) => item.id === command.grantId);
    if (!grant || grant.revision !== command.expectedRevision || grant.status !== "active")
      conflict();
    check(Number.isSafeInteger(current.epoch + 1));
    grant.status = "revoked";
    grant.revision++;
    grant.revokedAt = command.revokedAt;
    database
      .prepare("UPDATE authority_grants_v4 SET record_json = ? WHERE id = ?")
      .run(JSON.stringify(grant), grant.id);
    database
      .prepare("UPDATE authority_profiles_v4 SET epoch = ? WHERE profile_id = ?")
      .run(current.epoch + 1, command.profileId);
    return snapshot(database, command.profileId);
  }
  const source = command.source;
  keys(source, ["sourceId", "executable", "directory", "requireUserApproval", "status"]);
  check(
    text(source.sourceId) &&
      text(source.executable) &&
      (runsWindows() ? win32 : posix).isAbsolute(source.executable) &&
      text(source.directory) &&
      typeof source.requireUserApproval === "boolean" &&
      ["configured", "revoked", "migrated"].includes(source.status),
  );
  const old = current.legacySources.find((item) => item.sourceId === source.sourceId);
  if (
    old &&
    (!isDeepStrictEqual({ ...old, status: source.status }, source) ||
      (old.status !== "configured" && old.status !== source.status))
  )
    conflict();
  database
    .prepare(
      "INSERT INTO authority_legacy_v4 VALUES (?, ?, ?) ON CONFLICT(profile_id, source_id) DO UPDATE SET source_json = excluded.source_json",
    )
    .run(command.profileId, source.sourceId, JSON.stringify(source));
  return undefined;
}
