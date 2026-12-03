export const MUTATIONS = ["call", "never", "allow"] as const;
export type MutationPolicy = (typeof MUTATIONS)[number];

/** Package settings (Settings > Plugins tab > Package settings > Kubernetes settings); every field is optional. */
export interface Configuration {
  /** The kubectl program (default `kubectl`, found on PATH and the usual install folders). */
  readonly kubectl: string;
  /** A kubeconfig file handed to kubectl as KUBECONFIG; empty means kubectl's own lookup. */
  readonly kubeconfig: string;
  /** Pins every call to this context: a call naming another one is refused. Empty: the current context. */
  readonly context: string;
  /** Pins every namespaced call to this namespace. Empty: the call's own, else the context's default. */
  readonly namespace: string;
  /** A regular expression (case-insensitive) a context name matches to be protected. Empty: none is. */
  readonly protectedContexts: string;
  /** `call`: a mutation on a protected context needs `allowProtected: true`; `never`: refused; `allow`: no guard. */
  readonly protectedMutations: MutationPolicy;
  /** Seconds a kubectl call may run before it is stopped. */
  readonly timeoutSeconds: number;
  /** Seconds `rollout status` waits for a rollout to finish. */
  readonly rolloutSeconds: number;
  /** The most replicas `k8s.scale` sets. */
  readonly maxReplicas: number;
  /** Rows a table result holds. */
  readonly rows: number;
  /** Characters of one cell kept. */
  readonly cellChars: number;
  /** Characters of a text result (describe, logs, diff) kept. */
  readonly outputChars: number;
  /** Log lines `k8s.logs` reads when the call gives no tail. */
  readonly logLines: number;
  /** Rows of the resource table in the panel. */
  readonly panelRows: number;
  /** Show the context in the status line. */
  readonly statusSegment: boolean;
  /** The status segment's text; `{context}` and `{namespace}` are replaced. */
  readonly statusFormat: string;
  /** Draw the status segment in the danger colour on a protected context. */
  readonly statusTone: boolean;
}

export const DEFAULTS: Configuration = {
  kubectl: "kubectl",
  kubeconfig: "",
  context: "",
  namespace: "",
  protectedContexts: "prod",
  protectedMutations: "call",
  timeoutSeconds: 30,
  rolloutSeconds: 60,
  maxReplicas: 50,
  rows: 50,
  cellChars: 120,
  outputChars: 8000,
  logLines: 100,
  panelRows: 12,
  statusSegment: true,
  statusFormat: "k8s {context}",
  statusTone: true,
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  timeoutSeconds: [1, 600],
  rolloutSeconds: [1, 600],
  maxReplicas: [1, 1000],
  rows: [1, 200],
  cellChars: [10, 300],
  outputChars: [500, 16000],
  logLines: [1, 2000],
  panelRows: [1, 60],
};
const TEXTS = [
  "kubectl",
  "kubeconfig",
  "context",
  "namespace",
  "protectedContexts",
  "statusFormat",
] as const;
const BOOLEANS = ["statusSegment", "statusTone"] as const;
const KNOWN = [...Object.keys(RANGES), ...TEXTS, ...BOOLEANS, "protectedMutations"];

/** What a context name, a namespace and a resource name may be: no leading dash, so no argument can pose as a flag. */
export const CONTEXT = /^[A-Za-z0-9_][A-Za-z0-9_.:@/=+-]{0,252}$/u;
export const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/u;

const fail = (why: string) => new Error(`Invalid kubernetes configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.includes("\0") || given.length > 1024)
      throw fail(`${key} must be text of at most 1024 characters`);
    out[key] = given;
  }
  for (const key of BOOLEANS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  const policy = input["protectedMutations"];
  if (policy !== undefined) {
    const chosen = MUTATIONS.find((name) => name === policy);
    if (chosen === undefined) throw fail(`protectedMutations is one of ${MUTATIONS.join(", ")}`);
    out["protectedMutations"] = chosen;
  }
  const config = out;
  if (/\s/u.test(config.kubectl)) throw fail("kubectl must be a program name or path");
  if (config.context !== "" && !CONTEXT.test(config.context))
    throw fail("context must be a context name");
  if (config.namespace !== "" && !NAMESPACE.test(config.namespace))
    throw fail("namespace must be a namespace name");
  try {
    isProtected(config, "");
  } catch {
    throw fail("protectedContexts must be a valid regular expression");
  }
  return config;
}

/** Whether `context` is one the settings protect. */
export const isProtected = (config: Configuration, context: string): boolean =>
  config.protectedContexts !== "" && new RegExp(config.protectedContexts, "iu").test(context);

/** A refusal or failure with a message for the model; `effects` says whether a change may have landed. */
export class KubeError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}
