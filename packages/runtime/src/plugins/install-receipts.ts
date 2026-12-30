import { createHash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { dirname, join, sep } from "node:path";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import {
  openPrivateSubdirectory,
  readPrivateUtf8,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { validatePluginManifestGraph } from "./manifest.ts";
import type { ProcessPluginHost } from "./process-host.ts";
import { isRecord, oneOf } from "../../../protocol/src/value-guards.ts";
import { isManifest } from "./manifest-cache.ts";
import { pinsOfficial, type PackageBytes } from "./catalog.ts";
import { stagedContents } from "./staged-tree.ts";

async function retireReadinessHost(host: ProcessPluginHost): Promise<void> {
  const result = await host.shutdown("failed");
  if (!["complete", "not_started"].includes(result.cleanup.status))
    throw new Error(`readiness process cleanup ${result.cleanup.status}`);
}

export interface ActivationResources {
  readonly signal: AbortSignal;
  /** Readiness must retain each start promise before awaiting it, even before bind/ready. */
  retainHost(host: Promise<ProcessPluginHost>): Promise<ProcessPluginHost>;
}

export interface RemovalResources {
  /** Pending readiness or effect resources produce an incomplete removal, never byte deletion. */
  settle(): Promise<readonly string[]>;
  release(): void;
}

export interface ReviewedArtifact {
  readonly sha256: string;
  readonly manifest: PluginManifest;
}
export interface ApprovalBinding extends ReviewedArtifact {
  readonly signature: "unsigned";
  readonly access: "full-user-access";
  readonly permissions:
    | { readonly mode: "required"; readonly capabilities: readonly string[] }
    | { readonly mode: "inherit-profile" };
}
export function approvalBinding(review: ReviewedArtifact): ApprovalBinding {
  if (!/^sha256:[a-f0-9]{64}$/u.test(review.sha256)) throw new TypeError("invalid artifact digest");
  return structuredClone({
    ...review,
    signature: "unsigned",
    access: "full-user-access",
    permissions:
      review.manifest.permissionMode === "inherit-profile"
        ? { mode: "inherit-profile" }
        : { mode: "required", capabilities: review.manifest.requestedCapabilities },
  });
}
export interface GraphRevision {
  readonly revision: string;
  readonly packages: readonly { readonly review: ReviewedArtifact; readonly directory: string }[];
}
interface Transaction {
  id: string;
  base: string;
  graph: GraphRevision;
  status: "prepared" | "committed" | "acknowledged" | "interrupted";
}
interface State {
  version: 1;
  active: GraphRevision;
  approvals: Record<string, { user: string; binding: ApprovalBinding }>;
  transactions: Transaction[];
  /** Installed packages that this or an earlier version's catalog pinned as official at install. */
  official?: OfficialInstall[];
}
/** Counts only for these archive bytes, and only while the unpacked files still have `contents`. */
interface OfficialInstall extends PackageBytes {
  readonly contents: string;
}
const LIMIT = 16 * 1024 * 1024;
// Twice the coarsest file timestamp (HFS+ and ext3: one second).
const RACY_NS = 2_000_000_000n;
const INITIAL: GraphRevision = { revision: "initial", packages: [] };

/** Runtime-only: never expose `approve` to plugins or model tools. */
export class InstallReceiptStore {
  readonly stagingDirectory: string;
  private readonly path: string;
  private readonly activations = new Set<{
    keys: readonly string[];
    controller: AbortController;
    stops: Promise<void>[];
    hosts: Set<ProcessPluginHost>;
    settled: boolean;
  }>();
  private readonly removals = new Set<string>();
  constructor(options: { stateDirectory: string; workspaceDirectory: string }) {
    this.path = join(
      openPrivateSubdirectory(
        options.stateDirectory,
        options.workspaceDirectory,
        "plugin-install-receipts",
      ),
      "state.json",
    );
    this.stagingDirectory = openPrivateSubdirectory(
      options.stateDirectory,
      options.workspaceDirectory,
      "plugin-packages",
    );
  }
  // The last validated state and the file stamp it came from. The digest lets an untrusted stamp
  // skip the parse when the bytes are unchanged.
  private validated:
    | {
        readonly stamp: string;
        readonly trusted: boolean;
        readonly digest?: string;
        readonly state: State;
      }
    | undefined;
  /**
   * Identity of the file and its directory, so that an equal trusted stamp skips rereading. Times
   * are coarse on some filesystems (Linux jiffy clock, HFS+ seconds), hence size, mode, owner and
   * inode too, and no trust for a file changed within `RACY_NS` of the read. The directory adds only
   * what the private read checks, since its lock file churns its times.
   */
  private stamp(): { readonly key: string; readonly racy: boolean } | undefined {
    const file = lstatSync(this.path, { bigint: true, throwIfNoEntry: false });
    if (!file) return undefined;
    const directory = lstatSync(dirname(this.path), { bigint: true });
    return {
      key: `${file.dev}:${file.ino}:${file.size}:${file.mode}:${file.uid}:${file.ctimeNs}/${directory.dev}:${directory.ino}:${directory.mode}:${directory.uid}`,
      racy: BigInt(Date.now()) * 1_000_000n - file.ctimeNs < RACY_NS,
    };
  }
  // Callers must not mutate the result; `update` works on a copy.
  private read(): State {
    const stamp = this.stamp();
    const known = this.validated;
    if (stamp !== undefined && known?.trusted && known.stamp === stamp.key) return known.state;
    const text = readPrivateUtf8(this.path, LIMIT);
    if (text === undefined) return { version: 1, active: INITIAL, approvals: {}, transactions: [] };
    const digest = createHash("sha256").update(text).digest("base64");
    const state = known?.digest === digest ? known.state : this.parse(text);
    // Stamped before the read: a write landing in between only forces one more full read.
    this.validated =
      stamp === undefined ? undefined : { stamp: stamp.key, trusted: !stamp.racy, digest, state };
    return state;
  }
  private parse(text: string): State {
    const state: unknown = JSON.parse(text);
    rebase(state, this.stagingDirectory);
    if (!isState(state, this.stagingDirectory)) throw new Error("invalid installation receipts");
    return state;
  }
  private update<T>(action: (state: State) => T, published?: (result: T) => void): T {
    return withPrivateFileLock(this.path, () => {
      const state = structuredClone(this.read());
      const result = action(state);
      writePrivateJsonAtomic(this.path, state, LIMIT, () => {
        // Remember our own write so the next read skips rereading and revalidating it.
        // Trusted even while racy: the publish renamed a new inode in, and only this store writes
        // the file (the runtime's socket lock), so a later change still differs in inode or size,
        // mode or owner unless it rewrote our bytes in place within one clock tick.
        const stamp = this.stamp();
        this.validated =
          stamp === undefined ? undefined : { stamp: stamp.key, trusted: true, state };
        published?.(result);
      });
      return result;
    });
  }
  approve(review: ReviewedArtifact, authenticatedUserInstance: string): string {
    if (!authenticatedUserInstance || authenticatedUserInstance.length > 256)
      throw new TypeError("authenticated user instance required");
    const binding = approvalBinding(review);
    const find = (state: State) =>
      Object.entries(state.approvals).find(
        ([, receipt]) =>
          receipt.user === authenticatedUserInstance && isDeepStrictEqual(receipt.binding, binding),
      )?.[0];
    // Every activation approves the whole graph again; a receipt already held needs no locked
    // rewrite of the receipts file, which would make each install cost grow with the installed set.
    const existing = find(this.read());
    if (existing) return existing;
    return this.update((state) => {
      const held = find(state);
      if (held) return held;
      const id = randomUUID();
      state.approvals[id] = { user: authenticatedUserInstance, binding };
      return id;
    });
  }
  requireApproval(id: string, review: ReviewedArtifact): void {
    this.requireApprovals([{ approvalReceipt: id, review }]);
  }
  /** Checks every receipt against one read of the receipts file. */
  requireApprovals(
    items: readonly { readonly approvalReceipt: string; readonly review: ReviewedArtifact }[],
  ): void {
    const { approvals } = this.read();
    for (const { approvalReceipt, review } of items) {
      const receipt = approvals[approvalReceipt];
      if (!receipt || !isDeepStrictEqual(receipt.binding, approvalBinding(review)))
        throw new Error("approval does not match reviewed artifact and permissions");
    }
  }
  /** A read-only view of the active graph's declared state for one package; never mutate it. */
  activeStateDeclaration(origin: string, id: string): PluginManifest["state"] | undefined {
    return this.read().active.packages.find(
      ({ review }) =>
        review.manifest.identity.origin === origin && review.manifest.identity.id === id,
    )?.review.manifest.state;
  }
  beginActivation(reviews: readonly ReviewedArtifact[]): ActivationResources & {
    /** False retires readiness children; unsettled effects continue to retain the installation. */
    release(committed: boolean): Promise<void>;
  } {
    const keys = reviews.map(stagedPackageKey);
    if (keys.some((key) => this.removals.has(key))) throw new Error("package removal in progress");
    const entry = {
      keys,
      controller: new AbortController(),
      stops: [] as Promise<void>[],
      hosts: new Set<ProcessPluginHost>(),
      settled: false,
    };
    this.activations.add(entry);
    return {
      signal: entry.controller.signal,
      retainHost: (pending) => {
        const retain = async () => {
          // A rejected start acquired no host; only retirement failures retain resources.
          const host = await pending.catch(() => undefined);
          if (!host) return;
          entry.hosts.add(host);
          if (entry.controller.signal.aborted) return retireReadinessHost(host);
          entry.controller.signal.addEventListener(
            "abort",
            () => {
              const stopping = retireReadinessHost(host);
              void stopping.catch(() => {});
              entry.stops.push(stopping);
            },
            { once: true },
          );
        };
        const stop = retain();
        void stop.catch(() => {});
        entry.stops.push(stop);
        return pending;
      },
      release: async (committed) => {
        entry.settled = true;
        if (!committed) entry.controller.abort();
        await Promise.all(entry.stops);
        if (committed || [...entry.hosts].every((host) => !host.removalStatus().pendingEffects))
          this.activations.delete(entry);
      },
    };
  }
  beginRemoval(review: ReviewedArtifact): RemovalResources {
    const key = stagedPackageKey(review);
    if (this.removals.has(key)) throw new Error("package removal in progress");
    // Validate and durably withdraw before touching live hosts or pending readiness.
    this.withdraw(review);
    this.removals.add(key);
    const pending = [...this.activations].filter((entry) => entry.keys.includes(key));
    for (const entry of pending) entry.controller.abort();
    return {
      settle: async () => {
        const results = await Promise.allSettled(pending.flatMap((entry) => entry.stops));
        if (results.every((result) => result.status === "fulfilled"))
          for (const entry of pending)
            if (
              entry.settled &&
              [...entry.hosts].every((host) => !host.removalStatus().pendingEffects)
            )
              this.activations.delete(entry);
        return [
          ...pending
            .filter((entry) => this.activations.has(entry))
            .map(() => "activation resource lease"),
          ...results.flatMap((result) =>
            result.status === "rejected" ? [`readiness cleanup: ${String(result.reason)}`] : [],
          ),
        ];
      },
      release: () => this.removals.delete(key),
    };
  }
  hasInstallationReference(review: ReviewedArtifact): boolean {
    const state = this.read();
    const key = stagedPackageKey(review);
    return (
      state.active.packages.some((item) => stagedPackageKey(item.review) === key) ||
      state.transactions.some(
        (transaction) =>
          transaction.status === "prepared" &&
          transaction.base === state.active.revision &&
          transaction.graph.packages.some((item) => stagedPackageKey(item.review) === key),
      )
    );
  }
  /** Withdrawal invalidates captured drafts and prepared activations, not user history. */
  withdraw(review: ReviewedArtifact): void {
    this.update((state) => {
      state.approvals = Object.fromEntries(
        Object.entries(state.approvals).filter(
          ([, receipt]) => !isDeepStrictEqual(receipt.binding, approvalBinding(review)),
        ),
      );
      // An atomic survivor cutover may already have withdrawn these bytes. Invalidate
      // old prepared plans without publishing a second, unprepared live generation.
      for (const transaction of state.transactions)
        if (transaction.status === "prepared") transaction.status = "interrupted";
      const packages = state.active.packages.filter(
        (item) => !isDeepStrictEqual(item.review, review),
      );
      if (packages.length === state.active.packages.length) return;
      const graph: GraphRevision = { revision: randomUUID(), packages };
      const manifests = graph.packages.map((item) => item.review.manifest);
      if (
        validatePluginManifestGraph(
          manifests,
          manifests.map((item) => item.identity),
        ).status !== "disclosed"
      )
        throw new Error("package is required by the installed graph; remove dependents first");
      state.transactions.push({
        id: randomUUID(),
        base: state.active.revision,
        graph,
        status: "committed",
      });
      state.active = graph;
      state.official = keptOfficial(state);
    });
  }
  currentGraphRevisionForAdmission(): GraphRevision {
    return structuredClone(this.read().active);
  }
  /** The state schema an installed package declares; reads without cloning the whole graph. */
  activeStateSchema(origin: string, id: string): number | undefined {
    return this.read().active.packages.find(
      ({ review }) =>
        review.manifest.identity.origin === origin && review.manifest.identity.id === id,
    )?.review.manifest.state.schema;
  }
  /** An installed package's review, read without cloning the whole graph; callers must not mutate it. */
  activeReview(
    origin: string,
    id: string,
  ): Readonly<GraphRevision["packages"][number]["review"]> | undefined {
    return this.read().active.packages.find(
      ({ review }) =>
        review.manifest.identity.origin === origin && review.manifest.identity.id === id,
    )?.review;
  }
  /** True for an installed package that declares no executable entry, so it never has a host. */
  isDeclarative(origin: string, id: string): boolean {
    return (
      this.read().active.packages.find(
        ({ review }) =>
          review.manifest.identity.origin === origin && review.manifest.identity.id === id,
      )?.review.manifest.entry.kind === "declarative"
    );
  }
  prepare(base: string, graph: GraphRevision): string {
    const id = randomUUID();
    this.update((state) => {
      if (state.active.revision !== base) throw new Error("active graph changed");
      state.transactions.push({ id, base, graph: structuredClone(graph), status: "prepared" });
    });
    return id;
  }
  /** The contents each recorded package was found to have: its files are read once per process. */
  private readonly foundContents = new Map<string, string>();
  /**
   * Whether an installed package is an official one: pinned by this version's catalog, or recorded
   * as pinned when it was installed, with its files unchanged since.
   */
  isOfficial(bytes: PackageBytes): boolean {
    const key = packageBytesKey(bytes);
    const record = this.read().official?.find((item) => packageBytesKey(item) === key);
    if (!record) return pinsOfficial(bytes);
    if (this.foundContents.get(key) === record.contents) return true;
    if (!this.holdsContents(record)) return false;
    this.foundContents.set(key, record.contents);
    return true;
  }
  private holdsContents(record: OfficialInstall): boolean {
    try {
      const directory = join(this.stagingDirectory, packageBytesKey(record), "package");
      return stagedContents(directory) === record.contents;
    } catch {
      return false; // Gone, or its seal was broken.
    }
  }
  /**
   * Record publication at rename; cleanup failure cannot authorize a state rollback. `installed` are
   * the packages whose archive this activation checked and unpacked: the only ones that can become
   * recorded as official.
   */
  commit(
    id: string,
    published?: (graph: GraphRevision) => void,
    installed: readonly ReviewedArtifact[] = [],
  ): GraphRevision {
    const checked = new Set(installed.map(stagedPackageKey));
    return this.update((state) => {
      const transaction = state.transactions.find((item) => item.id === id);
      if (
        !transaction ||
        transaction.status !== "prepared" ||
        state.active.revision !== transaction.base
      )
        throw new Error("activation transaction is not committable");
      for (const item of transaction.graph.packages)
        if (
          !Object.values(state.approvals).some((receipt) =>
            isDeepStrictEqual(receipt.binding, approvalBinding(item.review)),
          )
        )
          throw new Error("artifact approval withdrawn");
      transaction.status = "committed";
      state.active = transaction.graph;
      const held = keptOfficial(state);
      state.official = state.active.packages.flatMap(({ review, directory }) => {
        const bytes = packageBytes(review);
        const key = packageBytesKey(bytes);
        return checked.has(key) && pinsOfficial(bytes)
          ? [{ ...bytes, contents: stagedContents(directory) }]
          : held.filter((item) => packageBytesKey(item) === key);
      });
      return structuredClone(state.active);
    }, published);
  }
  /** A refused activation must not leave its graph in the receipts, which every read loads. */
  abandon(id: string): void {
    this.update((state) => {
      state.transactions = state.transactions.filter(
        (item) => item.id !== id || item.status !== "prepared",
      );
    });
  }
  acknowledge(id: string): void {
    this.update((state) => {
      const transaction = state.transactions.find((item) => item.id === id);
      if (
        !transaction ||
        (transaction.status !== "committed" && transaction.status !== "acknowledged")
      )
        throw new Error("activation is not committed");
      transaction.status = "acknowledged";
      // The active graph keeps its transaction (the state is valid only with it); earlier
      // acknowledged ones only repeat graphs nobody can roll back to, and interrupted ones
      // can never be committed (commit requires "prepared").
      state.transactions = state.transactions.filter(
        (item) =>
          item === transaction ||
          (item.status !== "interrupted" &&
            (item.status !== "acknowledged" || item.graph.revision === state.active.revision)),
      );
    });
  }
  recover(): {
    graph: GraphRevision;
    transactions: readonly { id: string; status: Transaction["status"] }[];
  } {
    return this.update((state) => {
      for (const transaction of state.transactions)
        if (transaction.status === "prepared") transaction.status = "interrupted";
      return {
        graph: structuredClone(state.active),
        transactions: state.transactions.map(({ id, status }) => ({ id, status })),
      };
    });
  }
}
const packageBytes = ({ manifest: { identity }, sha256 }: ReviewedArtifact): PackageBytes => ({
  origin: identity.origin,
  id: identity.id,
  digest: sha256,
});
const packageBytesKey = ({ origin, id, digest }: PackageBytes): string =>
  createHash("sha256")
    .update(JSON.stringify([origin, id, digest]))
    .digest("hex");
export const stagedPackageKey = (review: ReviewedArtifact): string =>
  packageBytesKey(packageBytes(review));

/** The official records of the packages still installed; a removed or replaced one loses its own. */
function keptOfficial(state: State): OfficialInstall[] {
  const installed = new Set(state.active.packages.map(({ review }) => stagedPackageKey(review)));
  return (state.official ?? []).filter((item) => installed.has(packageBytesKey(item)));
}

/**
 * A copied, moved or restored home still names its old path. A package keeps its place under
 * `plugin-packages`, so point it at this home's copy; `isState` then checks everything as before.
 */
function rebase(state: unknown, stagingDirectory: string): void {
  if (!isRecord(state)) return;
  const transactions: unknown = state["transactions"];
  const graphs = [
    state["active"],
    ...(Array.isArray(transactions) ? transactions : []).map((item: unknown) =>
      isRecord(item) ? item["graph"] : undefined,
    ),
  ];
  for (const graph of graphs) {
    if (!isRecord(graph) || !Array.isArray(graph["packages"])) continue;
    for (const item of graph["packages"] as unknown[]) {
      if (!isRecord(item) || !isReview(item["review"])) continue;
      const tail = join("plugin-packages", stagedPackageKey(item["review"]), "package");
      const recorded = item["directory"];
      if (typeof recorded === "string" && recorded.endsWith(sep + tail))
        item["directory"] = join(stagingDirectory, stagedPackageKey(item["review"]), "package");
    }
  }
}
function isReview(value: unknown): value is ReviewedArtifact {
  return (
    isRecord(value) &&
    typeof value["sha256"] === "string" &&
    /^sha256:[a-f0-9]{64}$/u.test(value["sha256"]) &&
    isManifest(value["manifest"])
  );
}
function isGraph(value: unknown, stagingDirectory: string): value is GraphRevision {
  if (!isRecord(value) || typeof value["revision"] !== "string") return false;
  const packages: unknown = value["packages"];
  if (!Array.isArray(packages)) return false;
  const reviews: ReviewedArtifact[] = [];
  const list: readonly unknown[] = packages;
  for (const item of list) {
    if (!isRecord(item) || !isReview(item["review"])) return false;
    if (item["directory"] !== join(stagingDirectory, stagedPackageKey(item["review"]), "package"))
      return false;
    reviews.push(item["review"]);
  }
  return (
    validatePluginManifestGraph(
      reviews.map((review) => review.manifest),
      reviews.map((review) => review.manifest.identity),
    ).status === "disclosed"
  );
}
function isBinding(value: unknown): value is ApprovalBinding {
  return (
    isReview(value) &&
    isDeepStrictEqual(value, approvalBinding({ sha256: value.sha256, manifest: value.manifest }))
  );
}
function isTransaction(value: unknown, stagingDirectory: string): value is Transaction {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["base"] === "string" &&
    oneOf(["prepared", "committed", "acknowledged", "interrupted"], value["status"]) &&
    isGraph(value["graph"], stagingDirectory)
  );
}
const isOfficialInstall = (value: unknown): value is OfficialInstall =>
  isRecord(value) &&
  ["origin", "id", "digest", "contents"].every((name) => typeof value[name] === "string");
function isState(value: unknown, stagingDirectory: string): value is State {
  if (
    !isRecord(value) ||
    value["version"] !== 1 ||
    !isGraph(value["active"], stagingDirectory) ||
    !isRecord(value["approvals"]) ||
    !Object.values(value["approvals"]).every(
      (item) =>
        isRecord(item) &&
        typeof item["user"] === "string" &&
        item["user"] !== "" &&
        isBinding(item["binding"]),
    ) ||
    (value["official"] !== undefined &&
      !(Array.isArray(value["official"]) && value["official"].every(isOfficialInstall)))
  )
    return false;
  const list: unknown = value["transactions"];
  if (!Array.isArray(list)) return false;
  const transactions: Transaction[] = [];
  const entries: readonly unknown[] = list;
  for (const item of entries) {
    if (!isTransaction(item, stagingDirectory)) return false;
    transactions.push(item);
  }
  const active = value["active"];
  return (
    isDeepStrictEqual(active, INITIAL) ||
    transactions.some(
      (item) =>
        (item.status === "committed" || item.status === "acknowledged") &&
        isDeepStrictEqual(item.graph, active),
    )
  );
}
