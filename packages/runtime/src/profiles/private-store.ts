import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

import {
  PrivateFileBusyError,
  listPrivateJsonFiles,
  openPrivateSubdirectory,
  readPrivateJson,
  readPrivateUtf8,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { ProfileDraftCatalog } from "./drafts.ts";
import { type ProfileRevision, type PrivateSavedSidebarState } from "./drafts/types.ts";
import {
  REMOVE,
  PROFILE_SECTIONS,
  type ProfileDefinition,
  type ProfileEntry,
  type ProfileSection,
  type SectionSource,
} from "./resolve.ts";

const PROFILE_FILE_LIMIT = 1_048_576;
const VALUE_TAG = "__sypi_private_profile_value_v1__";
const SECTIONS = new Set<ProfileSection>(PROFILE_SECTIONS);

type StoredProfile =
  | {
      readonly schemaVersion: 1;
      readonly id: string;
      readonly status: "available";
      readonly definition: unknown;
    }
  | {
      readonly schemaVersion: 1;
      readonly id: string;
      readonly status: "deleted";
      readonly revision: string;
    };

type StoredProfileState =
  | { readonly status: "missing" }
  | { readonly status: "available"; readonly revision: string }
  | { readonly status: "deleted"; readonly revision: string };

class SavedProfileReadMap extends Map<string, ProfileEntry> {
  readonly #read: (profileId: string) => ProfileEntry | undefined;
  readonly #loaded = new Set<string>();

  constructor(read: (profileId: string) => ProfileEntry | undefined) {
    super();
    this.#read = read;
  }

  override get(profileId: string): ProfileEntry | undefined {
    if (!this.#loaded.has(profileId)) {
      const entry = this.#read(profileId);
      this.#loaded.add(profileId);
      if (entry) this.set(profileId, entry);
    }
    return super.get(profileId);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function profileFileName(id: string): string {
  return `${createHash("sha256").update(id).digest("hex")}.json`;
}

function profilePath(directory: string, id: string): string {
  return join(directory, profileFileName(id));
}

/**
 * The listing a write RPC replies with: one taken before its committed writes, with them applied, in
 * listProfiles() order (by file name). Taking the listing first refuses a corrupt sibling before any
 * effect, and building the reply from it means nothing is read, so nothing can fail, after the commit.
 */
export function profilesAfterWrite(
  before: readonly ProfileDefinition[],
  write: { readonly saved: ProfileDefinition | undefined } | { readonly deleted: string },
): readonly ProfileDefinition[] {
  const id = "deleted" in write ? write.deleted : write.saved?.id;
  if (id === undefined) return before;
  const kept = before.filter((profile) => profile.id !== id);
  if ("saved" in write && write.saved) kept.push(write.saved);
  return Object.freeze(
    kept
      .map((profile) => [profileFileName(profile.id), profile] as const)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([, profile]) => profile),
  );
}

function encodeProfileValue(value: unknown, depth = 0, active = new Set<object>()): unknown {
  if (depth > 64) throw new TypeError("profile nesting exceeds 64");
  if (value === REMOVE) return { [VALUE_TAG]: "remove" };
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    if (active.has(value)) throw new TypeError("cyclic profile data");
    active.add(value);
    const encoded = value.map((item: unknown) => encodeProfileValue(item, depth + 1, active));
    active.delete(value);
    return encoded;
  }
  if (!isObject(value)) throw new TypeError("profile data must be JSON-compatible");
  if (active.has(value)) throw new TypeError("cyclic profile data");
  active.add(value);
  const entries = Object.entries(value).map(([key, item]) => [
    key,
    encodeProfileValue(item, depth + 1, active),
  ]);
  active.delete(value);
  if (Object.hasOwn(value, VALUE_TAG)) return { [VALUE_TAG]: "object", entries };
  return Object.fromEntries(entries);
}

function decodeProfileValue(value: unknown, depth = 0): unknown {
  if (depth > 64) throw new TypeError("profile nesting exceeds 64");
  if (Array.isArray(value))
    return value.map((item: unknown) => decodeProfileValue(item, depth + 1));
  if (!isObject(value)) return value;
  if (Object.hasOwn(value, VALUE_TAG)) {
    if (exactKeys(value, [VALUE_TAG]) && value[VALUE_TAG] === "remove") return REMOVE;
    if (
      exactKeys(value, [VALUE_TAG, "entries"]) &&
      value[VALUE_TAG] === "object" &&
      Array.isArray(value["entries"])
    ) {
      const decoded: Record<string, unknown> = Object.create(null);
      for (const pair of value["entries"]) {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string")
          throw new TypeError("profile object escape is malformed");
        if (Object.hasOwn(decoded, pair[0])) throw new TypeError("duplicate profile object key");
        decoded[pair[0]] = decodeProfileValue(pair[1], depth + 1);
      }
      return decoded;
    }
    throw new TypeError("unsupported private profile value tag");
  }
  const decoded: Record<string, unknown> = Object.create(null);
  for (const [key, item] of Object.entries(value))
    decoded[key] = decodeProfileValue(item, depth + 1);
  return decoded;
}

function validSource(value: unknown): value is SectionSource {
  if (!isObject(value) || typeof value["kind"] !== "string") return false;
  if (value["kind"] === "none") return exactKeys(value, ["kind"]);
  if (value["kind"] === "follow")
    return (
      exactKeys(value, ["kind", "profileId", "section"]) &&
      validId(value["profileId"]) &&
      typeof value["section"] === "string" &&
      SECTIONS.has(value["section"] as ProfileSection)
    );
  if (value["kind"] === "snapshot")
    return (
      exactKeys(value, ["kind", "section"]) &&
      isObject(value["section"]) &&
      exactKeys(value["section"], ["values", "provenance"]) &&
      isObject(value["section"]["values"]) &&
      isObject(value["section"]["provenance"])
    );
  return false;
}

function validateDefinition(value: unknown, id: string): ProfileDefinition {
  if (
    !isObject(value) ||
    !exactKeys(value, ["id", "displayName", "revision", "sections"]) ||
    value["id"] !== id ||
    typeof value["displayName"] !== "string" ||
    value["displayName"].length === 0 ||
    typeof value["revision"] !== "string" ||
    value["revision"].length === 0 ||
    !isObject(value["sections"])
  ) {
    throw new TypeError(`private profile ${id} has an invalid definition`);
  }
  for (const [section, raw] of Object.entries(value["sections"])) {
    if (!SECTIONS.has(section as ProfileSection) || !isObject(raw))
      throw new TypeError(`private profile ${id} has an unsupported section`);
    if (Object.keys(raw).some((key) => key !== "source" && key !== "local"))
      throw new TypeError(`private profile ${id} has an unsupported section field`);
    if (Object.hasOwn(raw, "source") && !validSource(raw["source"]))
      throw new TypeError(`private profile ${id} has an invalid section source`);
    if (Object.hasOwn(raw, "local") && !isObject(raw["local"]))
      throw new TypeError(`private profile ${id} has an invalid local section`);
  }
  return value as unknown as ProfileDefinition;
}

function freezeTree<T>(value: T, seen = new Set<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) freezeTree(child, seen);
  return Object.freeze(value);
}

function validateRecord(
  path: string,
  raw: unknown,
): { readonly id: string; readonly entry: ProfileEntry; readonly state: StoredProfileState } {
  if (
    !isObject(raw) ||
    raw["schemaVersion"] !== 1 ||
    !validId(raw["id"]) ||
    typeof raw["status"] !== "string"
  ) {
    throw new TypeError(`private profile file is malformed: ${path}`);
  }
  const id = raw["id"];
  if (path !== profilePath(dirname(path), id))
    throw new TypeError(`private profile file identity does not match its name: ${path}`);
  if (
    raw["status"] === "available" &&
    exactKeys(raw, ["schemaVersion", "id", "status", "definition"])
  ) {
    const definition = validateDefinition(decodeProfileValue(raw["definition"]), id);
    return {
      id,
      entry: freezeTree({ status: "available" as const, definition }),
      state: { status: "available", revision: definition.revision },
    };
  }
  if (
    raw["status"] === "deleted" &&
    exactKeys(raw, ["schemaVersion", "id", "status", "revision"]) &&
    typeof raw["revision"] === "string" &&
    raw["revision"].length > 0
  ) {
    return {
      id,
      entry: Object.freeze({ status: "deleted" }),
      state: { status: "deleted", revision: raw["revision"] },
    };
  }
  throw new TypeError(`private profile file has unsupported state: ${path}`);
}

function sameState(left: StoredProfileState, right: StoredProfileState): boolean {
  if (left.status !== right.status) return false;
  if (left.status === "missing" || right.status === "missing") return true;
  return left.revision === right.revision;
}

function stateOf(record: StoredProfile | undefined): StoredProfileState {
  if (!record) return { status: "missing" };
  return record.status === "available"
    ? {
        status: "available",
        revision: String((record.definition as Record<string, unknown>)["revision"]),
      }
    : { status: "deleted", revision: record.revision };
}

function sortedIds(ids: Iterable<string>): readonly string[] {
  return [...new Set(ids)].toSorted();
}

interface CachedProfile {
  readonly text: string;
  readonly record: StoredProfile;
  readonly entry: ProfileEntry;
}

function parseProfile(path: string, text: string): CachedProfile {
  const { id, state, entry } = validateRecord(path, JSON.parse(text));
  const record: StoredProfile = Object.freeze(
    state.status === "deleted"
      ? { schemaVersion: 1, id, status: "deleted", revision: state.revision }
      : {
          schemaVersion: 1,
          id,
          status: "available",
          definition: (entry as Extract<ProfileEntry, { status: "available" }>).definition,
        },
  );
  return { text, record, entry };
}

interface PrivateProfileStoreOptions {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
}

export class PrivateProfileStore {
  readonly #directory: string;
  #observed: Map<string, StoredProfileState> | undefined;
  #catalogObserved = false;
  /** Parsed, frozen records by path, reused only while the file's text is unchanged. */
  #parsed = new Map<string, CachedProfile>();

  constructor(options: PrivateProfileStoreOptions) {
    this.#directory = openPrivateSubdirectory(
      options.stateDirectory,
      options.workspaceDirectory,
      "profiles",
    );
  }

  listProfiles(): readonly ProfileDefinition[] {
    return Object.freeze(
      [...this.loadProfiles().values()]
        .filter(
          (entry): entry is Extract<ProfileEntry, { status: "available" }> =>
            entry.status === "available",
        )
        .map((entry) => entry.definition),
    );
  }

  loadProfile(profileId: string): ProfileEntry | undefined {
    if (!validId(profileId)) throw new TypeError("profile id is invalid");
    const path = profilePath(this.#directory, profileId);
    const raw = readPrivateJson(path, PROFILE_FILE_LIMIT);
    const record = raw === undefined ? undefined : validateRecord(path, raw);
    if (record && record.id !== profileId)
      throw new TypeError(`private profile file identity does not match requested id: ${path}`);
    this.#observed ??= new Map();
    if (!this.#catalogObserved && !this.#observed.has(profileId))
      this.#observed.set(profileId, record?.state ?? { status: "missing" });
    return record?.entry;
  }

  loadProfiles(): ReadonlyMap<string, ProfileEntry> {
    const records = this.#readAll();
    if (!this.#catalogObserved) {
      this.#observed ??= new Map();
      for (const [id, record] of records)
        if (!this.#observed.has(id)) this.#observed.set(id, stateOf(record));
      this.#catalogObserved = true;
    }
    return new Map([...this.#parsed.values()].map(({ record, entry }) => [record.id, entry]));
  }

  savedProfileReadMap(): ReadonlyMap<string, ProfileEntry> {
    // Canonical resolution discovers dependencies; each durable ID is read once per projection.
    return new SavedProfileReadMap((profileId) => {
      if (!validId(profileId)) return undefined;
      const path = profilePath(this.#directory, profileId);
      let raw: unknown;
      try {
        raw = readPrivateJson(path, PROFILE_FILE_LIMIT);
      } catch (error) {
        return {
          status:
            error instanceof SyntaxError ||
            error instanceof RangeError ||
            (error instanceof TypeError && error.message === "private state is not valid UTF-8")
              ? "corrupt"
              : "unreadable",
        };
      }
      if (raw === undefined) return undefined;
      try {
        const record = validateRecord(path, raw);
        return record.id === profileId ? record.entry : { status: "corrupt" };
      } catch {
        return { status: "corrupt" };
      }
    });
  }

  create(profile: ProfileDefinition, revisions: readonly ProfileRevision[]): readonly string[] {
    if (!this.#observed) this.loadProfiles();
    const path = profilePath(this.#directory, profile.id);
    try {
      // ponytail: one catalog lock; per-profile locks only if write throughput warrants it.
      return withPrivateFileLock(join(this.#directory, ".catalog.json"), () => {
        const read = this.#reader();
        const changed = this.#changedIds(read, revisions);
        const target = read(profile.id);
        if (!sameState(this.#observedState(profile.id), stateOf(target)))
          return sortedIds([...changed, profile.id]);
        if (target) return sortedIds([...changed, profile.id]);
        if (changed.length > 0) return changed;
        const record = this.#availableRecord(profile);
        writePrivateJsonAtomic(path, record, PROFILE_FILE_LIMIT);
        this.#observed?.set(profile.id, stateOf(record));
        return [];
      });
    } catch (error) {
      if (error instanceof PrivateFileBusyError) return [profile.id];
      throw error;
    }
  }

  save(profile: ProfileDefinition, revisions: readonly ProfileRevision[]): readonly string[] {
    if (!this.#observed) this.loadProfiles();
    const path = profilePath(this.#directory, profile.id);
    try {
      return withPrivateFileLock(join(this.#directory, ".catalog.json"), () => {
        const read = this.#reader();
        const changed = this.#changedIds(read, revisions);
        if (!sameState(this.#observedState(profile.id), stateOf(read(profile.id))))
          return sortedIds([...changed, profile.id]);
        if (changed.length > 0) return changed;
        const record = this.#availableRecord(profile);
        writePrivateJsonAtomic(path, record, PROFILE_FILE_LIMIT);
        this.#observed?.set(profile.id, stateOf(record));
        return [];
      });
    } catch (error) {
      if (error instanceof PrivateFileBusyError) return [profile.id];
      throw error;
    }
  }

  delete(profileId: string): boolean {
    if (!validId(profileId)) throw new TypeError("profile id is invalid");
    if (!this.#observed) this.loadProfiles();
    const path = profilePath(this.#directory, profileId);
    try {
      return withPrivateFileLock(join(this.#directory, ".catalog.json"), () => {
        const prior = this.#reader()(profileId);
        if (!sameState(this.#observedState(profileId), stateOf(prior))) return false;
        if (prior?.status === "deleted") return true;
        const priorState = stateOf(prior);
        const record: StoredProfile = {
          schemaVersion: 1,
          id: profileId,
          status: "deleted",
          revision: priorState.status === "available" ? priorState.revision : randomUUID(),
        };
        writePrivateJsonAtomic(path, record, PROFILE_FILE_LIMIT);
        this.#observed?.set(profileId, stateOf(record));
        return true;
      });
    } catch (error) {
      if (error instanceof PrivateFileBusyError) return false;
      throw error;
    }
  }

  /**
   * Reads the named profiles only, once each, through the same checked read as the listing. A write
   * reads its target and revisions, not every sibling: the caller validates the whole catalog before
   * the write when its reply lists it (see profilesAfterWrite).
   */
  #reader(): (profileId: string) => StoredProfile | undefined {
    const seen = new Map<string, StoredProfile | undefined>();
    return (profileId) => {
      if (seen.has(profileId)) return seen.get(profileId);
      const path = profilePath(this.#directory, profileId);
      const text = readPrivateUtf8(path, PROFILE_FILE_LIMIT);
      const prior = this.#parsed.get(path);
      const record =
        text === undefined
          ? undefined
          : (prior?.text === text ? prior : parseProfile(path, text)).record;
      seen.set(profileId, record);
      return record;
    };
  }

  /** Every listed profile; the parse is reused while the text matches, so the cost stays in the read. */
  #readAll(): Map<string, StoredProfile> {
    const records = new Map<string, StoredProfile>();
    const parsed = new Map<string, CachedProfile>();
    for (const path of listPrivateJsonFiles(this.#directory)) {
      const name = path.split(/[\\/]/u).at(-1);
      if (!name || !/^[a-f0-9]{64}\.json$/u.test(name))
        throw new TypeError(`private profile file name is invalid: ${path}`);
      // Text identity, not stat: a same-size rewrite within the timestamp resolution must show.
      const text = readPrivateUtf8(path, PROFILE_FILE_LIMIT);
      if (text === undefined) throw new TypeError(`private profile file is malformed: ${path}`);
      const prior = this.#parsed.get(path);
      const current = prior?.text === text ? prior : parseProfile(path, text);
      const { id } = current.record;
      if (records.has(id)) throw new TypeError(`duplicate private profile identity: ${id}`);
      records.set(id, current.record);
      parsed.set(path, current);
    }
    // Replacing the map drops profiles whose files left the listing.
    this.#parsed = parsed;
    return records;
  }

  #availableRecord(profile: ProfileDefinition): StoredProfile {
    if (!validId(profile.id)) throw new TypeError("profile id is invalid");
    validateDefinition(profile, profile.id);
    return {
      schemaVersion: 1,
      id: profile.id,
      status: "available",
      definition: encodeProfileValue(profile),
    };
  }

  #observedState(profileId: string): StoredProfileState {
    return this.#observed?.get(profileId) ?? { status: "missing" };
  }

  #changedIds(
    read: (profileId: string) => StoredProfile | undefined,
    revisions: readonly ProfileRevision[],
  ): readonly string[] {
    const changed: string[] = [];
    for (const { profileId } of revisions) {
      if (!sameState(this.#observedState(profileId), stateOf(read(profileId))))
        changed.push(profileId);
    }
    return sortedIds(changed);
  }
}

export class PrivateProfileCatalog extends ProfileDraftCatalog {
  readonly #store: PrivateProfileStore;

  constructor(
    input: ConstructorParameters<typeof ProfileDraftCatalog>[0],
    store: PrivateProfileStore,
  ) {
    const profiles = new Map(input.profiles);
    for (const [id, entry] of store.loadProfiles()) profiles.set(id, entry);
    super({ ...input, profiles }, store);
    this.#store = store;
  }

  listProfiles(): readonly ProfileDefinition[] {
    return this.#store.listProfiles();
  }

  loadProfile(profileId: string): ProfileEntry | undefined {
    return this.#store.loadProfile(profileId);
  }

  override readSavedSidebar(profileId: string): PrivateSavedSidebarState {
    try {
      return this.readSavedSidebarFrom(profileId, this.#store.savedProfileReadMap());
    } catch {
      return { profileId, status: "unavailable", reason: "runtime-unavailable" };
    }
  }
}

export function openPrivateProfileStore(options: PrivateProfileStoreOptions): PrivateProfileStore {
  return new PrivateProfileStore(options);
}

export function openPrivateProfileCatalog(
  input: ConstructorParameters<typeof ProfileDraftCatalog>[0] & PrivateProfileStoreOptions,
): PrivateProfileCatalog {
  const { stateDirectory, workspaceDirectory, ...catalogInput } = input;
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  return new PrivateProfileCatalog(catalogInput, store);
}
