import type { Card } from "../src/card.ts";
import { configuration } from "../src/config.ts";
import type { Engine } from "../src/engine.ts";
import { open } from "../src/engines.ts";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-nodes.ts";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export function folder(): string {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-database-")));
  boxes.push(dir);
  return dir;
}

/** A SQLite file with a small shop: customers (indexed), orders (foreign key), a view and a blob. */
export function shop(dir: string, name = "shop.db"): string {
  const file = join(dir, name);
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL, name TEXT, note TEXT DEFAULT 'none');
    CREATE UNIQUE INDEX customers_email ON customers (email);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE, total REAL, placed TEXT, photo BLOB);
    CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100;
    INSERT INTO customers (id, email, name) VALUES (1, 'ada@example.com', 'Ada'), (2, 'bob@example.com', NULL), (3, 'cy@example.com', 'Cy');
  `);
  const insert = db.prepare(
    "INSERT INTO orders (customer_id, total, placed, photo) VALUES (?, ?, ?, ?)",
  );
  for (let at = 1; at <= 30; at++)
    insert.run(
      1 + (at % 3),
      at * 10,
      `2026-01-${String(at).padStart(2, "0")}`,
      at === 1 ? new Uint8Array([1, 2, 3]) : null,
    );
  db.close();
  return file;
}

/** A program that stands in for psql or mysql: records its arguments and environment, then runs `body`. */
export function fakeProgram(dir: string, name: string, body: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const file = join(bin, name);
  writeFileSync(
    file,
    `#!/bin/sh\n{ for a in "$@"; do printf '%s\\n' "$a"; done; } > "${dir}/${name}.args"\nenv > "${dir}/${name}.env"\n${body}\n`,
  );
  chmodSync(file, 0o755);
  return file;
}

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);
export const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => (node.kind === "text" ? [node.text] : []));

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "database" },
} as unknown as PluginHostInstance;

export function app(
  workspace: string,
  config: unknown,
  /** The passwords the person entered in Settings, by connection id. */
  secrets: Record<string, string> = {},
) {
  let asked: { kind: string; name?: string } = { kind: "" };
  /** Every dialog the plugin raised; `confirm` is what the person answers. */
  const dialogs: string[] = [];
  const person = { confirm: false };
  const panels: { children: Node[]; fallback: string; required: string[] }[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      asked = params["effect"] as typeof asked;
      const delivery = (params["effect"] as { delivery?: { view: never } }).delivery;
      if (delivery) {
        const view = delivery.view as {
          root: { children: Node[] };
          fallback: { text: string };
          requiredInteractions: string[];
        };
        // What the host checks of a publication: a valid tree that uses exactly the interactions declared.
        const used = getPublicClientNodeInteractions(view.root);
        if (used === null || used.toSorted().join() !== view.requiredInteractions.toSorted().join())
          throw new Error(
            `invalid view: ${JSON.stringify(view.requiredInteractions)} vs ${JSON.stringify(used)}`,
          );
        panels.push({
          children: view.root.children,
          fallback: view.fallback.text,
          required: view.requiredInteractions,
        });
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute" && asked.kind === "secret.read")
      return { status: "completed", value: { secret: secrets[asked.name ?? ""] ?? null } };
    if (method === "host.effect.execute" && asked.kind === "dialog.ask") {
      const { title, message } = asked as unknown as { title: string; message: string };
      dialogs.push(`${title} ${message}`);
      return {
        status: "completed",
        value: { outcome: "answered", selected: [], text: null, confirmed: person.confirm },
      };
    }
    if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(
    instance,
    request,
    { registrationId: "r", revision: "v1" },
    workspace,
  );
  const scope = (run = "panel-run") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const latest = () => panels.at(-1)?.children ?? [];
  const press = (nodeId: string) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value: { kind: "press" },
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    consumer,
    panels,
    dialogs,
    person,
    latest,
    call: (tool: string, input: unknown, signal?: AbortSignal) =>
      consumer.invoke(
        "occ",
        scope("run"),
        tool,
        input as never,
        5000,
        signal,
      ) as unknown as Promise<Card>,
    command: (text?: string) => consumer.command("occ", scope(), text),
    press,
    type: (nodeId: string, text: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope(),
        nodeId,
        value: { kind: "input", text },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    labels: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.label] : [])),
    picked: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "button" && node.selected === true ? [node.label] : [],
      ),
    texts: () => texts(latest()),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}

export type Harness = ReturnType<typeof app>;

export async function refusal(call: Promise<unknown>): Promise<string> {
  const failed = await call.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(failed instanceof Error)) throw new Error("the call was expected to fail");
  return failed.message;
}

export const sqliteConnection = (file: string, extra: Record<string, unknown> = {}) => ({
  id: "shop",
  kind: "sqlite",
  path: file,
  ...extra,
});

/** The engine of the first connection in `raw` settings, for tests that go below the tools. */
export function engineOf(workspace: string, raw: unknown): Engine {
  const config = configuration(raw);
  const [connection] = config.connections;
  if (!connection) throw new Error("the settings name no connection");
  return open({ config, connection, workspace });
}
