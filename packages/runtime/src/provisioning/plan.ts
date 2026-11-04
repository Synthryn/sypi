import { createHash } from "node:crypto";
import { posix } from "node:path";

/** Hard ceilings; a pinned artifact may be smaller but never larger. */
export const PROVISION_LIMITS = Object.freeze({
  downloadBytes: 256 * 1024 * 1024,
  extractedBytes: 1024 * 1024 * 1024,
  entries: 100_000,
  steps: 16,
  scriptTimeoutMs: 600_000,
  scriptOutputBytes: 64 * 1024,
});

export interface ArtifactRef {
  readonly url: string;
  /** Lowercase hex SHA-256 of the exact downloaded bytes. */
  readonly sha256: string;
  readonly size: number;
}

export type ProvisionStep =
  | {
      /** A pinned archive or single file fetched over https. */
      readonly adapter: "download";
      readonly artifact: ArtifactRef;
      readonly archive: "none" | "tgz";
      readonly stripComponents: number;
      /** Destination inside the runtime directory: a file for "none", a directory for "tgz". */
      readonly path: string;
    }
  | {
      /** One npm registry tarball. No dependency resolution, no lifecycle scripts. */
      readonly adapter: "npm";
      readonly registry: string;
      readonly name: string;
      readonly version: string;
      /** SRI `sha512-<base64>` from the registry packument. */
      readonly integrity: string;
      readonly size: number;
      readonly path: string;
    }
  | {
      /** One Git commit fetched over https; hooks, filters and submodules are never run. */
      readonly adapter: "git";
      readonly url: string;
      readonly commit: string;
      readonly path: string;
    }
  | {
      /** A pinned script run once with a scrubbed environment inside the runtime directory. */
      readonly adapter: "script";
      readonly script: ArtifactRef;
      readonly interpreter: "sh" | "node";
      readonly args: readonly string[];
      readonly timeoutMs: number;
      readonly produces: readonly string[];
    };

export interface ProvisionPlan {
  readonly kind: string;
  readonly version: string;
  /** Executable inside the runtime directory that must exist after all steps. */
  readonly entry: string;
  readonly steps: readonly ProvisionStep[];
}

const KIND = /^[a-z][a-z0-9-]{0,31}$/u;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]{1,32})?$/u;
const HEX64 = /^[a-f0-9]{64}$/u;

function fail(message: string): never {
  throw new Error(`Invalid provisioning plan: ${message}`);
}

export function relativeRuntimePath(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    value.includes("\\") ||
    value.includes("\0") ||
    posix.isAbsolute(value) ||
    posix.normalize(value) !== value ||
    value.split("/").some((part) => part === ".." || part === "")
  )
    return fail(`${label} must be a normalized relative path`);
  return value;
}

export function httpsUrl(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > 2048)
    return fail(`${label} must be an https URL`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail(`${label} must be an https URL`);
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    url.href.replace(/\/$/u, "") !== value.replace(/\/$/u, "")
  )
    return fail(`${label} must be a canonical https URL without credentials`);
  return value;
}

function exact(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail(`${label} shape`);
  const fields = value as Record<string, unknown>;
  const present = Object.keys(fields).toSorted();
  if (present.length !== keys.length || !keys.toSorted().every((key, i) => key === present[i]))
    return fail(`${label} fields`);
  return fields;
}

function artifact(value: unknown, label: string): ArtifactRef {
  const fields = exact(value, ["url", "sha256", "size"], label);
  const size = fields["size"];
  if (
    typeof fields["sha256"] !== "string" ||
    !HEX64.test(fields["sha256"]) ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > PROVISION_LIMITS.downloadBytes
  )
    return fail(`${label} digest or size`);
  return { url: httpsUrl(fields["url"], `${label} url`), sha256: fields["sha256"], size };
}

function step(value: unknown, index: number): ProvisionStep {
  const label = `step ${index}`;
  const adapter = (value as { adapter?: unknown } | null)?.adapter;
  if (adapter === "download") {
    const fields = exact(
      value,
      ["adapter", "artifact", "archive", "stripComponents", "path"],
      label,
    );
    const strip = fields["stripComponents"];
    if (
      (fields["archive"] !== "none" && fields["archive"] !== "tgz") ||
      typeof strip !== "number" ||
      !Number.isInteger(strip) ||
      strip < 0 ||
      strip > 4
    )
      return fail(`${label} archive options`);
    return {
      adapter,
      artifact: artifact(fields["artifact"], `${label} artifact`),
      archive: fields["archive"],
      stripComponents: strip,
      path: fields["path"] === "." ? "." : relativeRuntimePath(fields["path"], `${label} path`),
    };
  }
  if (adapter === "npm") {
    const fields = exact(
      value,
      ["adapter", "registry", "name", "version", "integrity", "size", "path"],
      label,
    );
    const size = fields["size"];
    if (
      typeof fields["name"] !== "string" ||
      !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(fields["name"]) ||
      typeof fields["version"] !== "string" ||
      !VERSION.test(fields["version"]) ||
      typeof fields["integrity"] !== "string" ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(fields["integrity"]) ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > PROVISION_LIMITS.downloadBytes
    )
      return fail(`${label} package pin`);
    return {
      adapter,
      registry: httpsUrl(fields["registry"], `${label} registry`).replace(/\/$/u, ""),
      name: fields["name"],
      version: fields["version"],
      integrity: fields["integrity"],
      size,
      path: relativeRuntimePath(fields["path"], `${label} path`),
    };
  }
  if (adapter === "git") {
    const fields = exact(value, ["adapter", "url", "commit", "path"], label);
    if (typeof fields["commit"] !== "string" || !/^[a-f0-9]{40}$/u.test(fields["commit"]))
      return fail(`${label} commit must be a full 40-hex SHA-1`);
    return {
      adapter,
      url: httpsUrl(fields["url"], `${label} url`),
      commit: fields["commit"],
      path: fields["path"] === "." ? "." : relativeRuntimePath(fields["path"], `${label} path`),
    };
  }
  if (adapter === "script") {
    const fields = exact(
      value,
      ["adapter", "script", "interpreter", "args", "timeoutMs", "produces"],
      label,
    );
    const args = fields["args"];
    const produces = fields["produces"];
    const timeout = fields["timeoutMs"];
    if (
      (fields["interpreter"] !== "sh" && fields["interpreter"] !== "node") ||
      !Array.isArray(args) ||
      args.length > 32 ||
      !args.every((arg) => typeof arg === "string" && arg.length <= 256 && !arg.includes("\0")) ||
      !Array.isArray(produces) ||
      produces.length === 0 ||
      produces.length > 32 ||
      typeof timeout !== "number" ||
      !Number.isInteger(timeout) ||
      timeout < 1000 ||
      timeout > PROVISION_LIMITS.scriptTimeoutMs
    )
      return fail(`${label} script options`);
    return {
      adapter,
      script: artifact(fields["script"], `${label} script`),
      interpreter: fields["interpreter"],
      args: args as string[],
      timeoutMs: timeout,
      produces: produces.map((path) => relativeRuntimePath(path, `${label} produces`)),
    };
  }
  return fail(`${label} adapter`);
}

/** Strictly validate untrusted plan JSON; the result is the only form any adapter accepts. */
export function parseProvisionPlan(value: unknown): ProvisionPlan {
  const fields = exact(value, ["kind", "version", "entry", "steps"], "plan");
  const steps = fields["steps"];
  if (
    typeof fields["kind"] !== "string" ||
    !KIND.test(fields["kind"]) ||
    typeof fields["version"] !== "string" ||
    !VERSION.test(fields["version"]) ||
    !Array.isArray(steps) ||
    steps.length === 0 ||
    steps.length > PROVISION_LIMITS.steps
  )
    return fail("kind, version or steps");
  return {
    kind: fields["kind"],
    version: fields["version"],
    entry: relativeRuntimePath(fields["entry"], "entry"),
    steps: steps.map(step),
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** Identity of exactly what the user approved; any changed pin yields a different digest. */
export function planDigest(plan: ProvisionPlan): string {
  return `sha256:${createHash("sha256").update(canonical(plan)).digest("hex")}`;
}

const mib = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MiB`;

/** Plain-language disclosure of every download, command and destination for the approval UI. */
export function describePlan(plan: ProvisionPlan): string[] {
  const lines = [
    `Install ${plan.kind} ${plan.version} into the SyPi-owned runtime directory (entry ${plan.entry}); plan ${planDigest(plan)}.`,
  ];
  for (const [index, item] of plan.steps.entries()) {
    const n = `${index + 1}.`;
    if (item.adapter === "download")
      lines.push(
        `${n} Download ${item.artifact.url} (${mib(item.artifact.size)}, sha256 ${item.artifact.sha256})${item.archive === "tgz" ? ", unpack .tgz without running anything" : ""} to ${item.path}.`,
      );
    else if (item.adapter === "npm")
      lines.push(
        `${n} Download npm tarball ${item.name}@${item.version} from ${item.registry} (${mib(item.size)}, ${item.integrity}) to ${item.path}; no dependencies are installed and no lifecycle scripts run.`,
      );
    else if (item.adapter === "git")
      lines.push(
        `${n} Fetch Git commit ${item.commit} from ${item.url} to ${item.path}; hooks, filters and submodules are disabled.`,
      );
    else
      lines.push(
        `${n} RUN a script with your user authority: ${item.interpreter} <script> ${JSON.stringify(item.args)}; script ${item.script.url} (sha256 ${item.script.sha256}), timeout ${item.timeoutMs / 1000}s, must produce ${item.produces.join(", ")}. The script is not sandboxed and may use the network.`,
      );
  }
  return lines;
}
