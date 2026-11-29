import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { PLUGIN_RESPONSE_BYTES } from "../../../../protocol/src/schemas/plugin-manifest.ts";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../../storage/private-files.ts";

export interface NetworkDestination {
  readonly id: string;
  readonly revision: string;
  readonly url: string;
  readonly method: "POST" | "GET" | "PATCH" | "PUT" | "DELETE";
  readonly urlPrefix?: boolean;
  readonly allowPrivateAddresses: boolean;
  readonly loopbackDevelopment: boolean;
  readonly credentialReference: string | null;
  readonly returnCredentialedResponseBody?: boolean;
  /** Cap on a GET response body; defaults to the package's manifest cap, else DEFAULT_RESPONSE_BYTES, never above MAX_RESPONSE_BYTES. */
  readonly maxResponseBytes?: number;
  /** Allows workspace-file uploads and saved responses up to this size (MIN to MAX_FILE_BYTES). */
  readonly maxFileBytes?: number;
  readonly ca?: string;
}
const LIMIT = 64 * 1024;
/**
 * A response travels to the plugin inside one host frame, which the protocol caps at 64 KiB, so the
 * body cap stays below that: 16 KiB by default (the largest string every plugin SDK build accepts), at most 48 KiB. A
 * package's manifest `maxResponseBytes` or a destination's `maxResponseBytes` changes it within
 * that bound; memory is bounded by the cap because the transfer stops there.
 */
export const DEFAULT_RESPONSE_BYTES = 16 * 1024;
export const MAX_RESPONSE_BYTES = PLUGIN_RESPONSE_BYTES.max;
/** Files move through disk, not through a host frame, so the cap is only a sanity limit. */
export const MIN_FILE_BYTES = 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9._-]{1,128}$/u.test(value);

function validate(value: unknown): asserts value is NetworkDestination {
  if (!value || typeof value !== "object") throw new TypeError("invalid destination");
  const d = value as NetworkDestination;
  if (
    ![
      "allowPrivateAddresses,credentialReference,id,loopbackDevelopment,method,revision,url",
      "allowPrivateAddresses,ca,credentialReference,id,loopbackDevelopment,method,revision,url",
    ].includes(
      Object.keys(d)
        .filter(
          (key) =>
            key !== "returnCredentialedResponseBody" &&
            key !== "urlPrefix" &&
            key !== "maxResponseBytes" &&
            key !== "maxFileBytes",
        )
        .toSorted()
        .join(),
    ) ||
    !identifier(d.id) ||
    !identifier(d.revision) ||
    !["POST", "GET", "PATCH", "PUT", "DELETE"].includes(d.method) ||
    (d.urlPrefix !== undefined && typeof d.urlPrefix !== "boolean") ||
    typeof d.allowPrivateAddresses !== "boolean" ||
    typeof d.loopbackDevelopment !== "boolean" ||
    (d.credentialReference !== null && !identifier(d.credentialReference)) ||
    (d.maxResponseBytes !== undefined &&
      (!Number.isSafeInteger(d.maxResponseBytes) ||
        d.maxResponseBytes < 1024 ||
        d.maxResponseBytes > MAX_RESPONSE_BYTES)) ||
    (d.maxFileBytes !== undefined &&
      (!Number.isSafeInteger(d.maxFileBytes) ||
        d.maxFileBytes < MIN_FILE_BYTES ||
        d.maxFileBytes > MAX_FILE_BYTES)) ||
    (d.returnCredentialedResponseBody !== undefined &&
      typeof d.returnCredentialedResponseBody !== "boolean") ||
    (d.ca !== undefined &&
      (typeof d.ca !== "string" || !d.ca.trim() || Buffer.byteLength(d.ca) > 16384)) ||
    typeof d.url !== "string" ||
    Buffer.byteLength(d.url) > 4096
  )
    throw new TypeError("invalid destination");
  const url = new URL(d.url);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (d.urlPrefix && (url.search || !url.pathname.endsWith("/"))) ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && d.loopbackDevelopment)) ||
    (d.loopbackDevelopment && !d.allowPrivateAddresses)
  )
    throw new TypeError("invalid destination URL or policy");
}

/** Trusted user configuration only; deliberately absent from the plugin host API. */
export class PrivateNetworkDestinations {
  private readonly path: string;
  constructor(stateRoot: string, workspace: string) {
    this.path = join(
      openPrivateSubdirectory(stateRoot, workspace, "network-destinations"),
      "destinations.json",
    );
  }
  private read(): NetworkDestination[] {
    const value = readPrivateJson(this.path, LIMIT);
    if (value === undefined) return [];
    if (
      !value ||
      typeof value !== "object" ||
      !("schemaVersion" in value) ||
      value.schemaVersion !== 1 ||
      !("destinations" in value) ||
      !Array.isArray(value.destinations) ||
      Object.keys(value).toSorted().join() !== "destinations,schemaVersion"
    )
      throw new TypeError("invalid destination store");
    const seen = new Set<string>();
    for (const item of value.destinations) {
      validate(item);
      if (seen.has(item.id)) throw new TypeError("duplicate destination");
      seen.add(item.id);
    }
    return value.destinations;
  }
  listFromUser(): readonly NetworkDestination[] {
    return this.read();
  }
  resolve(id: string, revision: string): NetworkDestination {
    const found = this.read().find((d) => d.id === id && d.revision === revision);
    if (!found) throw new Error("destination missing or revised");
    return found;
  }
  setFromUser(input: Omit<NetworkDestination, "revision">): NetworkDestination {
    const destination = { ...input, revision: randomUUID() };
    validate(destination);
    return withPrivateFileLock(this.path, () => {
      const destinations = this.read().filter((d) => d.id !== destination.id);
      destinations.push(destination);
      writePrivateJsonAtomic(this.path, { schemaVersion: 1, destinations }, LIMIT);
      return destination;
    });
  }
  removeFromUser(id: string): void {
    withPrivateFileLock(this.path, () => {
      writePrivateJsonAtomic(
        this.path,
        { schemaVersion: 1, destinations: this.read().filter((d) => d.id !== id) },
        LIMIT,
      );
    });
  }
}
