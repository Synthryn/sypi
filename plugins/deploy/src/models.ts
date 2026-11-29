/** A refusal or failure with words the person or the model can act on. */
export class DeployError extends Error {}

export const PROVIDERS = ["vercel", "netlify", "fly", "cloudflare"] as const;
export type ProviderId = (typeof PROVIDERS)[number];
export const LABEL: Readonly<Record<ProviderId, string>> = {
  vercel: "Vercel",
  netlify: "Netlify",
  fly: "Fly.io",
  cloudflare: "Cloudflare Pages",
};

export const STATES = ["ready", "building", "queued", "error", "canceled"] as const;
export type State = (typeof STATES)[number];
export const ICON: Readonly<Record<State, string>> = {
  ready: "✔",
  building: "◔",
  queued: "…",
  error: "✖",
  canceled: "⊘",
};
export const TONE: Readonly<Record<State, "success" | "info" | "warning" | "danger" | "neutral">> =
  { ready: "success", building: "info", queued: "warning", error: "danger", canceled: "neutral" };

export const ACTIONS = ["promote", "rollback", "redeploy"] as const;
export type Action = (typeof ACTIONS)[number];

/** A project a provider hosts, as found in the workspace or named in the settings. */
export interface Project {
  readonly provider: ProviderId;
  /** The provider's id; empty when only the name is known. */
  readonly id: string;
  readonly name: string;
  /** Vercel team, Cloudflare account; empty for the person's own. */
  readonly team: string;
  /** What revealed it: a file name or "settings". */
  readonly found: string;
}

export interface Deployment {
  readonly id: string;
  /** What people call it: a short id, or `v12` for a Fly release. */
  readonly label: string;
  readonly state: State;
  readonly branch: string;
  readonly commit: string;
  readonly message: string;
  readonly url: string;
  /** Milliseconds since the epoch; 0 when unknown. */
  readonly created: number;
  /** `production`, `preview` or what the provider calls it. */
  readonly target: string;
  /** Provider-specific values an action needs (Vercel project id, Fly image). */
  readonly extra: Readonly<Record<string, string>>;
}

export interface Listing {
  readonly items: readonly Deployment[];
  /** The host cut the response at its size cap, so some deployments are missing. */
  readonly truncated: boolean;
}
export interface Lines {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
export const when = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? 0 : parsed;
};

/** A response the host cut may end in a half-read row: drop it rather than show invented fields. */
export const settled = <T>(rows: T[], truncated: boolean): T[] =>
  truncated ? rows.slice(0, -1) : rows;

export const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
/** First line only, so one cell stays one line. */
export const oneLine = (value: string): string => value.split(/\r?\n/u, 1)[0]?.trim() ?? "";
// ANSI colour and cursor sequences in build output.
export const plain = (value: string): string =>
  // oxlint-disable-next-line no-control-regex -- the escape character is the point
  value.replaceAll(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, "");

export function age(created: number, now: number): string {
  if (created <= 0) return "";
  const seconds = Math.max(0, Math.floor((now - created) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}
