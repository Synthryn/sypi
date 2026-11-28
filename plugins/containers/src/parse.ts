const objects = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : value && typeof value === "object"
      ? [value as Record<string, unknown>]
      : [];

/** Rows of a client's JSON output: one object per line (docker, nerdctl) or one array (podman, older compose). */
export function records(text: string): Record<string, unknown>[] {
  const body = text.trim();
  if (body === "") return [];
  if (body.startsWith("[")) return objects(JSON.parse(body));
  return body.split("\n").flatMap((line) => (line.trim() === "" ? [] : objects(JSON.parse(line))));
}

/** A scalar as text; anything else is nothing. */
export const show = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";

/** The first of `keys` the record has, matched ignoring case (clients disagree: ID, Id, id). */
export function pick(record: Record<string, unknown>, ...keys: string[]): unknown {
  const lower = new Map(Object.entries(record).map(([key, value]) => [key.toLowerCase(), value]));
  for (const key of keys) {
    const value = lower.get(key.toLowerCase());
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}
export const text = (record: Record<string, unknown>, ...keys: string[]): string => {
  const value = pick(record, ...keys);
  return Array.isArray(value) ? value.map(show).join(", ") : show(value);
};

export interface Container {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly state: string;
  readonly status: string;
  readonly ports: string;
  /** Compose service name, when the container belongs to a compose project. */
  readonly service: string;
  readonly unhealthy: boolean;
}

/** Ports as docker prints them, or built from podman's list of objects. */
function ports(record: Record<string, unknown>): string {
  const value = pick(record, "Ports", "Publishers");
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((port: Record<string, unknown>) => {
      const host = text(port, "host_port", "PublishedPort");
      const inner = text(port, "container_port", "TargetPort");
      const proto = text(port, "protocol", "Protocol");
      if (inner === "") return [];
      return [
        host === "" || host === "0"
          ? `${inner}/${proto || "tcp"}`
          : `${host}->${inner}/${proto || "tcp"}`,
      ];
    })
    .join(", ");
}

const labelOf = (record: Record<string, unknown>, key: string): string => {
  const labels = pick(record, "Labels");
  if (labels && typeof labels === "object") return show((labels as Record<string, unknown>)[key]);
  return typeof labels === "string"
    ? (new RegExp(`(?:^|,)${key.replaceAll(".", "\\.")}=([^,]*)`, "u").exec(labels)?.[1] ?? "")
    : "";
};

export function container(record: Record<string, unknown>): Container {
  const status = text(record, "Status");
  const state = (text(record, "State") || status.split(" ")[0] || "").toLowerCase();
  const health = text(record, "Health").toLowerCase();
  const name = (text(record, "Names", "Name") || text(record, "ID", "Id")).replace(/^\//u, "");
  return {
    id: text(record, "ID", "Id").slice(0, 12),
    name: name.split(",")[0]?.trim() ?? name,
    image: text(record, "Image"),
    state,
    status,
    ports: ports(record),
    service: text(record, "Service") || labelOf(record, "com.docker.compose.service"),
    unhealthy:
      health === "unhealthy" ||
      /\(unhealthy\)/u.test(status) ||
      state === "dead" ||
      state === "restarting",
  };
}

export const containers = (output: string): Container[] => records(output).map(container);
