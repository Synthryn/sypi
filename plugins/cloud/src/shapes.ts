import type { Provider } from "./config.ts";

export const KINDS = ["instances", "functions", "buckets", "databases"] as const;
export type Kind = (typeof KINDS)[number];

type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw =>
  typeof value === "object" && value !== null ? (value as Raw) : {};
const list = (value: unknown): Raw[] => (Array.isArray(value) ? value.map(obj) : []);
/** A value of a nested object by dotted path (`a.b`) or index (`a.0`), as text. */
export function at(value: unknown, path: string): string {
  let here: unknown = value;
  for (const step of path.split("."))
    here = obj(here)[step] ?? (Array.isArray(here) ? here[Number(step)] : undefined);
  if (typeof here === "string") return here;
  if (typeof here === "number" || typeof here === "boolean") return String(here);
  if (Array.isArray(here)) return here.map(String).join(", ");
  return "";
}
const first = (item: Raw, ...paths: string[]) =>
  paths.map((path) => at(item, path)).find((found) => found !== "") ?? "";
/** The last `/`-separated part: `zones/europe-west1-b` is `europe-west1-b`. */
const tail = (path: string) => path.split("/").at(-1) ?? "";

export interface Shape {
  /** The client arguments that list the kind as JSON. */
  readonly args: readonly string[];
  /** The items in the client's JSON. */
  readonly items: (json: unknown) => Raw[];
  readonly columns: readonly string[];
  readonly row: (item: Raw) => string[];
  /** The names `describe` matches the item by. */
  readonly names: (item: Raw) => string[];
}

const tag = (item: Raw, key: string) =>
  (list(item["Tags"]).find((entry) => entry["Key"] === key)?.["Value"] as string | undefined) ?? "";

export const SHAPES: Readonly<Record<Provider, Readonly<Record<Kind, Shape>>>> = {
  aws: {
    instances: {
      args: ["ec2", "describe-instances", "--output", "json"],
      items: (json) => list(obj(json)["Reservations"]).flatMap((entry) => list(entry["Instances"])),
      columns: ["ID", "Name", "State", "Type", "Zone", "Private IP", "Launched"],
      row: (item) => [
        at(item, "InstanceId"),
        tag(item, "Name"),
        at(item, "State.Name"),
        at(item, "InstanceType"),
        at(item, "Placement.AvailabilityZone"),
        at(item, "PrivateIpAddress"),
        at(item, "LaunchTime"),
      ],
      names: (item) => [at(item, "InstanceId"), tag(item, "Name")],
    },
    functions: {
      args: ["lambda", "list-functions", "--output", "json"],
      items: (json) => list(obj(json)["Functions"]),
      columns: ["Name", "Runtime", "Memory", "Timeout", "Modified"],
      row: (item) => [
        at(item, "FunctionName"),
        at(item, "Runtime"),
        `${at(item, "MemorySize")} MB`,
        `${at(item, "Timeout")} s`,
        at(item, "LastModified"),
      ],
      names: (item) => [at(item, "FunctionName")],
    },
    buckets: {
      args: ["s3api", "list-buckets", "--output", "json"],
      items: (json) => list(obj(json)["Buckets"]),
      columns: ["Name", "Created"],
      row: (item) => [at(item, "Name"), at(item, "CreationDate")],
      names: (item) => [at(item, "Name")],
    },
    databases: {
      args: ["rds", "describe-db-instances", "--output", "json"],
      items: (json) => list(obj(json)["DBInstances"]),
      columns: ["ID", "Engine", "Version", "Class", "Status", "Endpoint"],
      row: (item) => [
        at(item, "DBInstanceIdentifier"),
        at(item, "Engine"),
        at(item, "EngineVersion"),
        at(item, "DBInstanceClass"),
        at(item, "DBInstanceStatus"),
        at(item, "Endpoint.Address"),
      ],
      names: (item) => [at(item, "DBInstanceIdentifier")],
    },
  },
  gcloud: {
    instances: {
      args: ["compute", "instances", "list", "--format=json"],
      items: list,
      columns: ["Name", "Zone", "Type", "Status", "Internal IP", "External IP"],
      row: (item) => [
        at(item, "name"),
        tail(at(item, "zone")),
        tail(at(item, "machineType")),
        at(item, "status"),
        at(item, "networkInterfaces.0.networkIP"),
        at(item, "networkInterfaces.0.accessConfigs.0.natIP"),
      ],
      names: (item) => [at(item, "name")],
    },
    functions: {
      args: ["functions", "list", "--format=json"],
      items: list,
      columns: ["Name", "Region", "Runtime", "State", "Updated"],
      row: (item) => [
        tail(at(item, "name")),
        at(item, "name").split("/")[3] ?? "",
        first(item, "runtime", "buildConfig.runtime"),
        first(item, "state", "status"),
        first(item, "updateTime"),
      ],
      names: (item) => [tail(at(item, "name"))],
    },
    buckets: {
      args: ["storage", "buckets", "list", "--format=json"],
      items: list,
      columns: ["Name", "Location", "Class", "Created"],
      row: (item) => [
        first(item, "name", "storage_url"),
        first(item, "location"),
        first(item, "storage_class", "storageClass"),
        first(item, "creation_time", "timeCreated"),
      ],
      names: (item) => [first(item, "name", "storage_url")],
    },
    databases: {
      args: ["sql", "instances", "list", "--format=json"],
      items: list,
      columns: ["Name", "Version", "Region", "Tier", "State"],
      row: (item) => [
        at(item, "name"),
        at(item, "databaseVersion"),
        at(item, "region"),
        at(item, "settings.tier"),
        at(item, "state"),
      ],
      names: (item) => [at(item, "name")],
    },
  },
  az: {
    instances: {
      args: ["vm", "list", "--show-details", "--output", "json"],
      items: list,
      columns: ["Name", "Group", "Location", "Size", "Power state", "Private IP"],
      row: (item) => [
        at(item, "name"),
        at(item, "resourceGroup"),
        at(item, "location"),
        at(item, "hardwareProfile.vmSize"),
        at(item, "powerState"),
        at(item, "privateIps"),
      ],
      names: (item) => [at(item, "name")],
    },
    functions: {
      args: ["functionapp", "list", "--output", "json"],
      items: list,
      columns: ["Name", "Group", "Location", "State", "Kind"],
      row: (item) => [
        at(item, "name"),
        at(item, "resourceGroup"),
        at(item, "location"),
        at(item, "state"),
        at(item, "kind"),
      ],
      names: (item) => [at(item, "name")],
    },
    buckets: {
      args: ["storage", "account", "list", "--output", "json"],
      items: list,
      columns: ["Name", "Group", "Location", "Kind", "SKU"],
      row: (item) => [
        at(item, "name"),
        at(item, "resourceGroup"),
        at(item, "location"),
        at(item, "kind"),
        at(item, "sku.name"),
      ],
      names: (item) => [at(item, "name")],
    },
    databases: {
      args: ["sql", "server", "list", "--output", "json"],
      items: list,
      columns: ["Name", "Group", "Location", "Version", "State"],
      row: (item) => [
        at(item, "name"),
        at(item, "resourceGroup"),
        at(item, "location"),
        at(item, "version"),
        at(item, "state"),
      ],
      names: (item) => [at(item, "name")],
    },
  },
};

/** The client arguments that read recent logs of a function or service, and how to turn the answer into lines. */
export interface LogShape {
  readonly args: readonly string[];
  readonly lines: (stdout: string) => string[];
}

const ENTRY = (item: Raw) =>
  first(
    item,
    "textPayload",
    "jsonPayload.message",
    "protoPayload.status.message",
    "protoPayload.methodName",
  );

/** Cloud Logging filter for a function or service name; the name is validated to letters, digits, `_` and `-`. */
export const gcloudFilter = (name: string) =>
  `(resource.labels.function_name="${name}" OR resource.labels.service_name="${name}")`;

export const LOGS = {
  aws: (service: string, since: string): LogShape => ({
    args: [
      "logs",
      "tail",
      service.startsWith("/") ? service : `/aws/lambda/${service}`,
      "--since",
      since,
      "--format",
      "short",
    ],
    lines: (stdout) => stdout.split("\n").filter((line) => line !== ""),
  }),
  gcloud: (service: string, since: string, limit: number): LogShape => ({
    args: [
      "logging",
      "read",
      gcloudFilter(service),
      `--limit=${limit}`,
      `--freshness=${since}`,
      "--format=json",
    ],
    // The newest entry comes first; logs read oldest first.
    lines: (stdout) =>
      list(JSON.parse(stdout || "[]"))
        .toReversed()
        .map((item) =>
          `${at(item, "timestamp")} ${at(item, "severity") || "DEFAULT"} ${ENTRY(item)}`.trimEnd(),
        ),
  }),
  az: (resourceId: string, since: string, limit: number): LogShape => ({
    args: [
      "monitor",
      "activity-log",
      "list",
      "--resource-id",
      resourceId,
      "--offset",
      since,
      "--max-events",
      String(limit),
      "--output",
      "json",
    ],
    lines: (stdout) =>
      list(JSON.parse(stdout || "[]"))
        .toReversed()
        .map((item) =>
          `${at(item, "eventTimestamp")} ${at(item, "level")} ${first(item, "operationName.localizedValue", "operationName.value")} ${at(item, "status.localizedValue")}`.trimEnd(),
        ),
  }),
} as const;
