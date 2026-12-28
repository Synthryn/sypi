import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { extname, isAbsolute, relative, resolve as resolvePath } from "node:path";
import {
  argumentsOf,
  MAX_ROWS,
  NAME,
  NAME_HINT,
  required,
  textCard,
  tableCard,
  whole,
  type Card,
} from "./card.ts";
import { KubeError } from "./config.ts";
import { guard, kubectl, resolve, scope, type Target } from "./kubectl.ts";
import { TARGET_KEYS, targetFacts, wanted, type Call } from "./tools.ts";

const GUARD_KEYS = TARGET_KEYS;
const MAX_MANIFEST = 1_048_576;

/** Resolves the call's target and applies the protected-context guard; nothing has run when this throws. */
async function mutationTarget(call: Call, args: Record<string, unknown>): Promise<Target> {
  const target = await resolve(call.config, wanted(args), call.signal);
  await guard(call.config, target, call.confirm);
  return target;
}

const done = (call: Call, summary: string, output: string, target: Target): Card =>
  textCard("change", summary, output.trim(), call.config, targetFacts(target));

export async function rollout(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...GUARD_KEYS, "action", "kind", "name", "toRevision"]);
  const action = args["action"];
  if (action !== "restart" && action !== "status" && action !== "undo")
    throw new KubeError("action is restart, status or undo");
  const kind = args["kind"] ?? "deployment";
  if (kind !== "deployment" && kind !== "statefulset" && kind !== "daemonset")
    throw new KubeError("kind is deployment, statefulset or daemonset");
  const name = required(args, "name", NAME, NAME_HINT);
  const revision = whole(args, "toRevision", 1, 1_000_000);
  if (revision !== undefined && action !== "undo")
    throw new KubeError("toRevision belongs to undo only");
  const target =
    action === "status"
      ? await resolve(call.config, wanted(args), call.signal)
      : await mutationTarget(call, args);
  const wait = call.config.rolloutSeconds;
  const ran = await kubectl(
    call.config,
    [
      "rollout",
      action,
      `${kind}/${name}`,
      ...scope(target),
      ...(action === "status" ? [`--timeout=${wait}s`] : []),
      ...(revision === undefined ? [] : [`--to-revision=${revision}`]),
    ],
    {
      signal: call.signal,
      writes: action !== "status",
      ...(action === "status" ? { timeoutMs: (wait + 10) * 1000 } : {}),
    },
  );
  return done(call, `rollout ${action} ${kind}/${name}`, ran.stdout || ran.stderr, target);
}

export async function scale(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...GUARD_KEYS, "kind", "name", "replicas"]);
  const kind = args["kind"] ?? "deployment";
  if (kind !== "deployment" && kind !== "statefulset" && kind !== "replicaset")
    throw new KubeError("kind is deployment, statefulset or replicaset");
  const name = required(args, "name", NAME, NAME_HINT);
  const replicas = whole(args, "replicas", 0, 1000);
  if (replicas === undefined) throw new KubeError("replicas is required");
  if (replicas > call.config.maxReplicas)
    throw new KubeError(
      `replicas ${replicas} is over maxReplicas (${call.config.maxReplicas}) in the package settings: nothing was changed.`,
    );
  const target = await mutationTarget(call, args);
  const ran = await kubectl(
    call.config,
    ["scale", `${kind}/${name}`, `--replicas=${replicas}`, ...scope(target)],
    { signal: call.signal, writes: true },
  );
  return done(call, `scaled ${kind}/${name} to ${replicas}`, ran.stdout || ran.stderr, target);
}

/** The controller starts a replacement; a bare pod is gone for good. */
export async function deletePod(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...GUARD_KEYS, "name"]);
  const name = required(args, "name", NAME, "a pod name");
  const target = await mutationTarget(call, args);
  const ran = await kubectl(call.config, ["delete", "pod", name, ...scope(target)], {
    signal: call.signal,
    writes: true,
  });
  return done(call, `deleted pod/${name}`, ran.stdout || ran.stderr, target);
}

interface Manifest {
  readonly file: string;
  readonly digest: string;
}

/** The manifest file inside the workspace and the digest that ties an apply to the diff the person saw. */
function manifestOf(call: Call, path: string, target: Target): Manifest {
  const root = realpathSync(call.workspace);
  let file: string;
  try {
    file = realpathSync(resolvePath(root, path));
  } catch {
    throw new KubeError(`${path} does not exist in the workspace.`);
  }
  const inside = relative(root, file);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new KubeError(`${path} is outside the workspace.`);
  const stat = lstatSync(file);
  if (!stat.isFile() || ![".yaml", ".yml", ".json"].includes(extname(file).toLowerCase()))
    throw new KubeError(`${path} must be a .yaml, .yml or .json file.`);
  if (stat.size > MAX_MANIFEST) throw new KubeError(`${path} is over 1 MiB.`);
  const digest = createHash("sha256")
    .update(`${target.context}\n${target.namespace ?? ""}\n`)
    .update(readFileSync(file))
    .digest("hex")
    // 32 hex characters: a longer run is masked as a credential in tool results.
    .slice(0, 32);
  return { file, digest };
}

const PATH = /^.{1,1024}$/su;

/** The temporary-folder names and timestamps kubectl puts in diff headers are noise: keep the object. */
const tidyDiff = (raw: string): string =>
  raw
    .replaceAll(/^diff .*\/(?:LIVE|MERGED)-.*\n/gmu, "")
    .replaceAll(/^(---|\+\+\+) \S*\/(?:LIVE|MERGED)-[^/\s]+\/(\S+).*$/gmu, "$1 $2");

/** A server-side dry run; nothing changes. */
export async function diffOf(
  call: Call,
  input: unknown,
): Promise<{ card: Card; changed: boolean }> {
  const args = argumentsOf(input, [...TARGET_KEYS, "path"]);
  const path = required(args, "path", PATH, "a workspace file path");
  const target = await resolve(call.config, wanted(args), call.signal);
  const manifest = manifestOf(call, path, target);
  const ran = await kubectl(call.config, ["diff", "--filename", manifest.file, ...scope(target)], {
    signal: call.signal,
    okCodes: [1],
  });
  const text = tidyDiff(ran.stdout);
  const added = (text.match(/^\+(?!\+\+)/gmu) ?? []).length;
  const removed = (text.match(/^-(?!--)/gmu) ?? []).length;
  const changed = ran.code !== 0;
  call.diffed.set(manifest.digest, Date.now());
  const card = textCard(
    "diff",
    changed ? `${path}: +${added} −${removed}` : `${path}: no changes`,
    text,
    call.config,
    [...targetFacts(target), { key: "digest", value: manifest.digest }],
  );
  return { card, changed };
}

export async function diff(call: Call, input: unknown): Promise<Card> {
  const { card, changed } = await diffOf(call, input);
  const advice = changed
    ? "Review this diff, then k8s.apply with this digest."
    : "The cluster already matches the manifest.";
  return { ...card, text: `${card.text}${card.text === "" ? "" : "\n"}${advice}` };
}

// An older diff no longer shows what the apply would change on the cluster.
const DIFF_VALID_MS = 15 * 60_000;

export async function apply(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...GUARD_KEYS, "path", "digest"]);
  const path = required(args, "path", PATH, "a workspace file path");
  const digest = required(args, "digest", /^[0-9a-f]{32}$/u, "the digest k8s.diff returned");
  const target = await resolve(call.config, wanted(args), call.signal);
  const manifest = manifestOf(call, path, target);
  if (manifest.digest !== digest || !(Date.now() - (call.diffed.get(digest) ?? 0) <= DIFF_VALID_MS))
    throw new KubeError(
      "The manifest or the target changed since k8s.diff, or that diff is over 15 minutes old or was never shown: run k8s.diff again, then apply with its digest. Nothing was changed.",
    );
  await guard(call.config, target, call.confirm);
  // The manifest could have been edited while the question was open.
  if (manifestOf(call, path, target).digest !== digest)
    throw new KubeError("The manifest changed: run k8s.diff again. Nothing was changed.");
  const ran = await kubectl(call.config, ["apply", "--filename", manifest.file, ...scope(target)], {
    signal: call.signal,
    writes: true,
  });
  const rows = ran.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const space = line.indexOf(" ");
      return space < 0 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
    });
  return tableCard(
    "apply",
    "object",
    { columns: ["Object", "Result"], rows },
    call.config,
    MAX_ROWS,
    targetFacts(target),
  );
}
