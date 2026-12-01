import { captureContributionData } from "../../../protocol/src/plugin-contribution-guards.ts";
import {
  contributionFeatureForKind,
  fitsContributionEnvelope,
  isContributionDescriptor,
  isContributionPlacement,
} from "../../../protocol/src/plugin-contribution-validation.ts";
import {
  type ContributionDescriptor,
  type ContributionMode,
  type ContributionReference,
  type ContributionMutation,
  type ContributionMutationResult,
  type ContributionRegistryError,
  type ContributionRegistryResult,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import {
  isPluginHostId,
  isPluginHostHandler,
  isPluginHostPackage,
  isPluginHostRevision,
  isPluginHostScope,
} from "../../../protocol/src/plugin-host-guards.ts";
import {
  type PluginHostPackage,
  type PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";

export interface ContributionOwner {
  readonly instanceId: string;
  readonly generation: string;
  readonly package: PluginHostPackage;
}
export interface ContributionRegistrationKey {
  readonly origin: string;
  readonly packageId: string;
  readonly contributionId: string;
  readonly generation: string;
}
export interface ContributionRecord {
  readonly key: ContributionRegistrationKey;
  readonly package: PluginHostPackage;
  readonly registrationId: string;
  readonly revision: string;
  readonly state: "described" | "eligible" | "draining" | "detached" | "disposed";
  readonly descriptor: ContributionDescriptor;
}
export type {
  ContributionMutation,
  ContributionMutationResult,
  ContributionRegistryError,
  ContributionRegistryResult,
} from "../../../protocol/src/plugin-contribution-contract.ts";

function rejected(reason: ContributionRegistryError): ContributionRegistryResult {
  return { status: "rejected", reason };
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, names: readonly string[]): boolean {
  return (
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (object(value))
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "";
}
function immutable<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}
function copy<T>(value: T): T {
  return immutable(structuredClone(value));
}
function ownerKey(owner: ContributionOwner): string {
  return canonical([owner.instanceId, owner.generation, owner.package]);
}
function registrationKey(
  owner: ContributionOwner,
  contributionId: string,
): ContributionRegistrationKey {
  return {
    origin: owner.package.origin,
    packageId: owner.package.id,
    contributionId,
    generation: owner.generation,
  };
}
export function compareContributionKeys(
  left: ContributionRegistrationKey,
  right: ContributionRegistrationKey,
): number {
  for (const key of ["origin", "packageId", "contributionId", "generation"] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  return 0;
}
function validOwner(owner: unknown): owner is ContributionOwner {
  return (
    object(owner) &&
    exact(owner, ["instanceId", "generation", "package"]) &&
    isPluginHostId(owner["instanceId"]) &&
    isPluginHostId(owner["generation"]) &&
    isPluginHostPackage(owner["package"])
  );
}
function mutation(value: unknown, mode: ContributionMode): value is ContributionMutation {
  if (!object(value)) return false;
  if (value["kind"] === "add")
    return (
      exact(value, ["kind", "descriptor"]) && isContributionDescriptor(value["descriptor"], mode)
    );
  if (!isPluginHostId(value["registrationId"]) || !isPluginHostRevision(value["expectedRevision"]))
    return false;
  if (value["kind"] === "replace")
    return (
      exact(value, ["kind", "registrationId", "expectedRevision", "descriptor"]) &&
      isContributionDescriptor(value["descriptor"], mode)
    );
  if (value["kind"] === "move")
    return exact(value, ["kind", "registrationId", "expectedRevision", "placement"]);
  return (
    (value["kind"] === "remove" || value["kind"] === "dispose") &&
    exact(value, ["kind", "registrationId", "expectedRevision"])
  );
}
function references(descriptor: ContributionDescriptor): readonly ContributionReference[] {
  if (descriptor.kind === "navigation") return [descriptor.target];
  if (descriptor.kind === "workflow") return [descriptor.route];
  return [];
}

/** Inert source model. Its callers must supply host-bound identities and reviewed declarations.
 * No method authenticates, grants permission, activates a handler, or proves cleanup. */
export class ContributionRegistry {
  readonly #namespace: string;
  readonly #mode: ContributionMode;
  #revision: string;
  #serial = 0;
  #records = new Map<string, ContributionRecord>();
  #owners = new Map<string, string>();
  // Owner key -> its instance id: ownership is asked R x H times per discovery, so parse once.
  #ownerInstances = new Map<string, string>();
  #layoutReferences = new Map<string, readonly ContributionReference[]>();
  #revoked = new Set<string>();
  #retained = new Map<string, ContributionRecord>();
  readonly #listeners = new Set<() => void>();
  readonly #prepared = new Set<string>();
  prepare(generation: string): void {
    this.#prepared.add(generation);
  }
  publish(generation: string): void {
    this.#prepared.delete(generation);
    this.#changed();
  }
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #changed(): void {
    for (const listener of this.#listeners) queueMicrotask(listener);
  }

  constructor(runtimeNamespace: string, mode: ContributionMode) {
    // The host must allocate a namespace never reused during this runtime's lifetime.
    // Leave room for lifetime counters in the bounded opaque wire identifiers.
    if (
      !isPluginHostId(runtimeNamespace) ||
      new TextEncoder().encode(runtimeNamespace).length > 128
    )
      throw new TypeError("invalid registry namespace");
    this.#namespace = runtimeNamespace;
    const modeData = captureContributionData(mode);
    if (modeData === undefined) throw new TypeError("invalid registry mode");
    this.#mode = copy(modeData as ContributionMode);
    this.#revision = `${runtimeNamespace}:registry:0`;
  }

  get revision(): string {
    return this.#revision;
  }

  ownedBy(registrationId: string, instanceId: string): boolean {
    const owner = this.#owners.get(registrationId);
    if (owner === undefined) return false;
    let instance = this.#ownerInstances.get(owner);
    if (instance === undefined) {
      const parts: unknown = JSON.parse(owner);
      if (!Array.isArray(parts) || typeof parts[0] !== "string")
        throw new TypeError("invalid registry owner key");
      instance = parts[0];
      this.#ownerInstances.set(owner, instance);
    }
    return instance === instanceId;
  }

  snapshot(): readonly ContributionRecord[] {
    return immutable(
      [...this.#records.values()]
        .filter((record) => !this.#prepared.has(record.key.generation))
        .toSorted((left, right) => compareContributionKeys(left.key, right.key)),
    );
  }

  discover(): readonly ContributionRecord[] {
    return immutable(
      this.snapshot().filter(
        (record) =>
          record.state === "described" && this.#referencesAvailable(record, this.#records),
      ),
    );
  }

  #referencesAvailable(
    record: ContributionRecord,
    records: ReadonlyMap<string, ContributionRecord>,
  ): boolean {
    const refs =
      record.descriptor.kind === "layout"
        ? (this.#layoutReferences.get(record.registrationId) ?? [])
        : references(record.descriptor);
    return refs.every((ref) => {
      const target = records.get(ref.registrationId);
      return (
        target !== undefined &&
        target.revision === ref.expectedRevision &&
        target.state === "described" &&
        this.#owners.get(target.registrationId) === this.#owners.get(record.registrationId) &&
        this.#referencesAvailable(target, records)
      );
    });
  }

  describe(
    ownerInput: ContributionOwner,
    reviewedInput: readonly ContributionDescriptor[],
    requestInput: unknown,
  ): ContributionRegistryResult {
    const owner = captureContributionData(ownerInput);
    const reviewed = captureContributionData(reviewedInput);
    const request = captureContributionData(requestInput);
    if (!validOwner(owner)) return rejected("not-authorized");
    if (reviewed === undefined || request === undefined) return rejected("invalid-descriptor");
    const identity = ownerKey(owner);
    if (this.#revoked.has(identity)) return rejected("stale-generation");
    if (
      !object(request) ||
      !exact(request, ["instanceId", "expectedRegistryRevision", "mutations"]) ||
      request["instanceId"] !== owner.instanceId
    )
      return rejected("not-authorized");
    if (request["expectedRegistryRevision"] !== this.#revision)
      return rejected("revision-conflict");
    const batch = request["mutations"];
    if (
      !Array.isArray(batch) ||
      batch.length > Math.min(32, this.#mode.limits.collectionEntries) ||
      !fitsContributionEnvelope(request, this.#mode)
    )
      return rejected("limit-exceeded");
    if (
      !Array.isArray(reviewed) ||
      reviewed.length > 128 ||
      !reviewed.every((item) => isContributionDescriptor(item, this.#mode))
    )
      return rejected("invalid-descriptor");
    const declarations = new Map(reviewed.map((item) => [item.contributionId, item]));
    if (declarations.size !== reviewed.length) return rejected("invalid-descriptor");
    const draft = new Map(this.#records);
    const owners = new Map(this.#owners);
    const layoutReferences = new Map(this.#layoutReferences);
    const touched = new Set<string>();
    const results: ContributionMutationResult[] = [];
    const changed = new Set<string>();
    let serial = this.#serial;
    const issue = (kind: string): string => `${this.#namespace}:${kind}:${++serial}`;
    for (const raw of batch) {
      if (
        object(raw) &&
        object(raw["descriptor"]) &&
        typeof raw["descriptor"]["kind"] === "string"
      ) {
        const feature = contributionFeatureForKind(raw["descriptor"]["kind"]);
        if (feature === undefined || !this.#mode.features.includes(feature))
          return rejected("unsupported-family");
      }
      if (!mutation(raw, this.#mode)) return rejected("invalid-descriptor");
      const item = raw;
      let record: ContributionRecord | undefined;
      if (item.kind === "add") {
        const key = registrationKey(owner, item.descriptor.contributionId);
        record = [...draft.values()].find(
          (candidate) =>
            canonical(candidate.key) === canonical(key) &&
            owners.get(candidate.registrationId) === identity,
        );
      } else {
        record = draft.get(item.registrationId);
        if (record === undefined) return rejected("unknown-registration");
        if (owners.get(record.registrationId) !== identity) {
          return rejected(
            record.key.origin === owner.package.origin &&
              record.key.packageId === owner.package.id &&
              record.key.generation !== owner.generation
              ? "stale-generation"
              : "not-authorized",
          );
        }
        if (record.revision !== item.expectedRevision) return rejected("revision-conflict");
      }
      const target =
        item.kind === "add"
          ? canonical(registrationKey(owner, item.descriptor.contributionId))
          : canonical(record?.key);
      if (touched.has(target)) return rejected("invalid-descriptor");
      touched.add(target);
      let kind: ContributionMutationResult["kind"] = "unchanged";
      if (item.kind === "add" || item.kind === "replace") {
        const declaration = declarations.get(item.descriptor.contributionId);
        if (declaration === undefined || canonical(declaration) !== canonical(item.descriptor))
          return rejected("undeclared-contribution");
        if (
          item.descriptor.kind === "workflow" &&
          !this.#mode.features.includes("contribution.hooks.v1")
        )
          return rejected("unsupported-family");
        if (
          record !== undefined &&
          (record.descriptor.kind !== item.descriptor.kind ||
            record.key.contributionId !== item.descriptor.contributionId)
        )
          return rejected("identity-conflict");
        if (record?.state === "disposed") return rejected("already-disposed");
        if (
          item.kind === "add" &&
          record !== undefined &&
          canonical(record.descriptor) !== canonical(item.descriptor)
        )
          return rejected("identity-conflict");
        if (record === undefined) {
          record = copy({
            key: registrationKey(owner, item.descriptor.contributionId),
            package: owner.package,
            registrationId: issue("registration"),
            revision: issue("record"),
            state: "described",
            descriptor: item.descriptor,
          });
          kind = "added";
        } else if (canonical(record.descriptor) !== canonical(item.descriptor)) {
          if (record.state !== "described") return rejected("invalid-descriptor");
          record = copy({ ...record, revision: issue("record"), descriptor: item.descriptor });
          kind = "replaced";
        }
      } else {
        if (record === undefined) return rejected("unknown-registration");
        if (item.kind === "move") {
          if (
            record.state !== "described" ||
            !isContributionPlacement(item.placement, record.descriptor.kind)
          )
            return rejected("invalid-descriptor");
          const descriptor = { ...record.descriptor, placement: item.placement };
          if (!isContributionDescriptor(descriptor, this.#mode))
            return rejected("invalid-descriptor");
          const declaration = declarations.get(descriptor.contributionId);
          if (declaration === undefined || canonical(declaration) !== canonical(descriptor))
            return rejected("undeclared-contribution");
          if (canonical(record.descriptor) !== canonical(descriptor)) {
            record = copy({ ...record, revision: issue("record"), descriptor });
            kind = "moved";
          }
        } else if (record.state === "disposed") {
          // Exact-revision repeated withdrawal preserves the terminal tombstone.
        } else if (item.kind === "dispose") {
          record = copy({ ...record, state: "disposed" });
          kind = "disposed";
        } else if (record.state !== "detached") {
          record = copy({ ...record, state: "detached" });
          kind = "removed";
        }
      }
      if (record === undefined) return rejected("invalid-descriptor");
      draft.set(record.registrationId, record);
      owners.set(record.registrationId, identity);
      if (kind !== "unchanged") changed.add(record.registrationId);
      results.push({
        kind,
        registrationId: record.registrationId,
        revision: record.revision,
        state: record.state,
      });
    }
    const ownRecords = [...draft.values()].filter(
      (record) => owners.get(record.registrationId) === identity,
    );
    if (ownRecords.length > Math.min(128, this.#mode.limits.collectionEntries))
      return rejected("limit-exceeded");
    if (ownRecords.filter((record) => record.descriptor.kind === "configuration").length > 1)
      return rejected("identity-conflict");
    // Validate new references at the complete post-transaction cut. Existing dependents may
    // become unavailable when their target changes; that never vetoes target withdrawal.
    for (const id of changed) {
      const record = draft.get(id);
      if (record === undefined || record.state !== "described") continue;
      if (record.descriptor.kind === "layout") {
        const refs: ContributionReference[] = [];
        for (const contributionId of record.descriptor.components) {
          const target = ownRecords.find(
            (candidate) => candidate.key.contributionId === contributionId,
          );
          if (!target) return rejected("invalid-descriptor");
          refs.push({ registrationId: target.registrationId, expectedRevision: target.revision });
        }
        layoutReferences.set(record.registrationId, refs);
      }
      const refs =
        record.descriptor.kind === "layout"
          ? (layoutReferences.get(id) ?? [])
          : references(record.descriptor);
      for (const ref of refs) {
        const target = draft.get(ref.registrationId);
        if (
          target === undefined ||
          target.state !== "described" ||
          target.revision !== ref.expectedRevision ||
          owners.get(target.registrationId) !== identity
        )
          return rejected("invalid-descriptor");
        if (
          (record.descriptor.kind === "layout" && target.descriptor.kind !== "component") ||
          (record.descriptor.kind === "navigation" &&
            target.descriptor.kind !== "component" &&
            target.descriptor.kind !== "layout") ||
          (record.descriptor.kind === "workflow" && target.descriptor.kind !== "controller")
        )
          return rejected("invalid-descriptor");
      }
    }
    const registryRevision = changed.size === 0 ? this.#revision : issue("registry");
    const reply = { registryRevision, results };
    if (
      !fitsContributionEnvelope(reply, this.#mode) ||
      !fitsContributionEnvelope({ registryRevision, records: ownRecords }, this.#mode)
    )
      return rejected("limit-exceeded");
    this.#records = draft;
    this.#owners = owners;
    this.#ownerInstances.clear();
    this.#layoutReferences = layoutReferences;
    this.#revision = registryRevision;
    this.#serial = serial;
    if (changed.size) this.#changed();
    return copy({ status: "described", ...reply });
  }

  detachOwner(
    ownerInput: ContributionOwner,
  ): { readonly registryRevision: string; readonly drain: "unknown" } | undefined {
    const owner = captureContributionData(ownerInput);
    if (!validOwner(owner)) return undefined;
    const identity = ownerKey(owner);
    this.#revoked.add(identity);
    let changed = false;
    for (const [id, record] of this.#records) {
      if (
        this.#owners.get(id) === identity &&
        record.state !== "detached" &&
        record.state !== "disposed"
      ) {
        this.#records.set(id, copy({ ...record, state: "detached" }));
        changed = true;
      }
    }
    if (changed) this.#revision = `${this.#namespace}:registry:${++this.#serial}`;
    if (changed) this.#changed();
    return { registryRevision: this.#revision, drain: "unknown" };
  }

  retainMetadata(
    ownerInput: ContributionOwner,
    referenceInput: ContributionReference,
  ): string | undefined {
    const owner = captureContributionData(ownerInput);
    const reference = captureContributionData(referenceInput);
    if (!validOwner(owner) || this.#retained.size >= 128 || this.#revoked.has(ownerKey(owner)))
      return undefined;
    if (
      !object(reference) ||
      !exact(reference, ["registrationId", "expectedRevision"]) ||
      !isPluginHostId(reference["registrationId"]) ||
      !isPluginHostRevision(reference["expectedRevision"])
    )
      return undefined;
    const record = this.#records.get(reference["registrationId"]);
    if (
      record === undefined ||
      record.state !== "described" ||
      record.revision !== reference["expectedRevision"] ||
      this.#owners.get(record.registrationId) !== ownerKey(owner)
    )
      return undefined;
    const id = `${this.#namespace}:reference:${++this.#serial}`;
    this.#retained.set(id, record);
    return id;
  }

  readRetainedMetadata(
    ownerInput: ContributionOwner,
    referenceId: string,
  ): ContributionRecord | undefined {
    const owner = captureContributionData(ownerInput);
    if (!validOwner(owner)) return undefined;
    const record = this.#retained.get(referenceId);
    return record !== undefined && this.#owners.get(record.registrationId) === ownerKey(owner)
      ? record
      : undefined;
  }
  releaseMetadata(owner: ContributionOwner, referenceId: string): boolean {
    return (
      this.readRetainedMetadata(owner, referenceId) !== undefined &&
      this.#retained.delete(referenceId)
    );
  }
}

const aliasPart = (text: string, limit: number): string =>
  text.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, limit);

/**
 * Provider-legal, readable names for the selected tools, in the caller's bounded order: the
 * sanitized `<package>__<tool>`. The double underscore keeps them apart from built-in names and
 * from `mcp_` aliases; a name that two tools would share (sanitizing can merge distinct ids) gets
 * its position appended, so a collision never selects another tool. Allocated once per selection.
 */
export function contributionToolAliases(
  keys: readonly Pick<ContributionRegistrationKey, "packageId" | "contributionId">[],
): string[] {
  const taken = new Set<string>();
  return keys.map(({ packageId, contributionId }, index) => {
    let base = `${aliasPart(packageId, 22)}__${aliasPart(contributionId, 34)}`;
    if (!/^[A-Za-z_]/u.test(base) || base.startsWith("mcp_")) base = `p${base}`;
    let alias = base;
    for (let attempt = 0; taken.has(alias); attempt++)
      alias = `${base}_${(index + attempt).toString(36)}`;
    taken.add(alias);
    return alias;
  });
}

export interface ContributionToolBinding {
  readonly alias: string;
  readonly registrationId: string;
  readonly key: ContributionRegistrationKey;
  readonly registrationRevision: string;
  readonly handler: Extract<ContributionDescriptor, { kind: "tool" }>["handler"];
  readonly inputSchemaRevision: string;
  readonly outputSchemaRevision: string;
  readonly description: string;
  readonly package: PluginHostPackage;
  readonly inputSchema: Extract<ContributionDescriptor, { kind: "tool" }>["inputSchema"];
  readonly outputSchema: Extract<ContributionDescriptor, { kind: "tool" }>["outputSchema"];
  readonly consent: Extract<ContributionDescriptor, { kind: "tool" }>["consent"];
}
type ContributionToolSelection = {
  readonly selectionId: string;
  readonly scope: PluginHostScope;
  readonly policy: {
    readonly revision: string;
    readonly maxBytes: number;
    readonly maxTools: number;
  };
  readonly bindings: readonly ContributionToolBinding[];
};

/** Only an explicit trusted selection of already authorized tool records belongs here.
 * Capturing inert bindings does not authorize a model request, invocation, or result. */
export function captureContributionToolMetadata(
  selectionId: string,
  scopeInput: PluginHostScope,
  policyInput: ContributionToolSelection["policy"],
  selectedAuthorizedRecordsInput: readonly ContributionRecord[],
): ContributionToolSelection | undefined {
  const scope = captureContributionData(scopeInput);
  const policyData = captureContributionData(policyInput);
  const records = captureContributionData(selectedAuthorizedRecordsInput);
  if (
    !object(policyData) ||
    !exact(policyData, ["revision", "maxBytes", "maxTools"]) ||
    !isPluginHostRevision(policyData["revision"]) ||
    typeof policyData["maxBytes"] !== "number" ||
    !Number.isSafeInteger(policyData["maxBytes"]) ||
    policyData["maxBytes"] < 3 ||
    policyData["maxBytes"] > 64 ||
    typeof policyData["maxTools"] !== "number" ||
    !Number.isSafeInteger(policyData["maxTools"]) ||
    policyData["maxTools"] < 1 ||
    policyData["maxTools"] > 32 ||
    !Array.isArray(records) ||
    !records.every(
      (record) => object(record) && object(record["key"]) && object(record["descriptor"]),
    )
  )
    return undefined;
  const policy = policyData as unknown as ContributionToolSelection["policy"];
  const selectedAuthorizedRecords = records as unknown as readonly ContributionRecord[];
  if (
    !isPluginHostId(selectionId) ||
    !isPluginHostScope(scope) ||
    !object(policy) ||
    !exact(policy, ["revision", "maxBytes", "maxTools"]) ||
    !isPluginHostRevision(policy.revision) ||
    !Number.isSafeInteger(policy.maxBytes) ||
    policy.maxBytes < 3 ||
    policy.maxBytes > 64 ||
    !Number.isSafeInteger(policy.maxTools) ||
    policy.maxTools < 1 ||
    policy.maxTools > 32 ||
    selectedAuthorizedRecords.length > policy.maxTools
  )
    return undefined;
  const sorted = selectedAuthorizedRecords.toSorted((left, right) =>
    compareContributionKeys(left.key, right.key),
  );
  if (new Set(sorted.map((record) => canonical(record.key))).size !== sorted.length)
    return undefined;
  const bindings: ContributionToolBinding[] = [];
  const aliases = contributionToolAliases(sorted.map((record) => record.key));
  for (const [index, record] of sorted.entries()) {
    if (
      record.state !== "eligible" ||
      record.descriptor.kind !== "tool" ||
      !isPluginHostPackage(record.package) ||
      record.key.origin !== record.package.origin ||
      record.key.packageId !== record.package.id ||
      record.key.contributionId !== record.descriptor.contributionId ||
      !isPluginHostId(record.key.generation) ||
      !isPluginHostId(record.registrationId) ||
      !isPluginHostRevision(record.revision) ||
      !isPluginHostId(record.descriptor.contributionId) ||
      !isPluginHostHandler(record.descriptor.handler) ||
      record.descriptor.inputSchemaRevision !== record.descriptor.handler.inputContract ||
      record.descriptor.outputSchemaRevision !== record.descriptor.handler.outputContract
    )
      return undefined;
    const alias = aliases[index];
    if (alias === undefined || alias.length > policy.maxBytes) return undefined;
    bindings.push({
      alias,
      registrationId: record.registrationId,
      key: record.key,
      registrationRevision: record.revision,
      handler: record.descriptor.handler,
      inputSchemaRevision: record.descriptor.inputSchemaRevision,
      outputSchemaRevision: record.descriptor.outputSchemaRevision,
      description: record.descriptor.description,
      package: record.package,
      inputSchema: record.descriptor.inputSchema,
      outputSchema: record.descriptor.outputSchema,
      consent: record.descriptor.consent,
    });
  }
  return copy({ selectionId, scope, policy, bindings });
}
