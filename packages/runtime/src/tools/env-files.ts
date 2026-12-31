import { basename, join, relative, sep } from "node:path";
import type {
  PluginHostDialogAsk,
  PluginHostDialogValue,
} from "../../../protocol/src/plugin-host-contract.ts";
import { showForApproval } from "../redaction/hidden-text.ts";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { askInFull } from "./ask-in-full.ts";
import { inside } from "./managed-files/identity.ts";

export const ENV_FILES_MODES = ["ask", "allow", "deny"] as const;
export type EnvFilesMode = (typeof ENV_FILES_MODES)[number];

/** A remembered answer: `always` allows dotenv files, `never` refuses them. */
export type EnvFileAnswer = "always" | "never";

export interface EnvFileStore {
  read(): EnvFileAnswer | null;
  write(answer: EnvFileAnswer): void;
}

let mode: EnvFilesMode = "ask";
let store: EnvFileStore | undefined;

export function setEnvFilesMode(next: EnvFilesMode): void {
  mode = next;
}

/** Where Always and Never are kept; set once at start, in the runtime's own state folder. */
export function setEnvFileStore(next: EnvFileStore | undefined): void {
  store = next;
}

/** The remembered answer lives in `settings/env-files.json`; deleting that file asks again. */
export function openEnvFileStore(stateDirectory: string, workspaceDirectory: string): EnvFileStore {
  const path = join(
    openPrivateSubdirectory(stateDirectory, workspaceDirectory, "settings"),
    "env-files.json",
  );
  return {
    read() {
      try {
        const value = readPrivateJson(path, 256);
        return value === "always" || value === "never" ? value : null;
      } catch {
        // An unreadable answer is no answer: the person is asked again.
        return null;
      }
    },
    write: (answer) => writePrivateJsonAtomic(path, answer, 256),
  };
}

const TEMPLATE = /\.(?:example|sample|template|dist)$/iu;

/** Files that usually hold a password, token or private key. */
const SECRET_NAMES = new Set(
  ".env .envrc .netrc .npmrc .pypirc .git-credentials .dockercfg kubeconfig id_rsa id_dsa id_ecdsa id_ed25519".split(
    " ",
  ),
);
const SECRET_EXTENSIONS = /\.(?:env|pem|key|p12|pfx)$/u;
const SECRET_CONFIGS = /(?:^|\/)(?:\.docker\/config\.json|\.kube\/config)$/u;

/** A dotenv, credential or key file, but not a template such as `.env.example`. */
export function isEnvFile(path: string): boolean {
  const name = basename(path).toLowerCase();
  if (TEMPLATE.test(name)) return false;
  return (
    SECRET_NAMES.has(name) ||
    name.startsWith(".env.") ||
    SECRET_EXTENSIONS.test(name) ||
    SECRET_CONFIGS.test(path.toLowerCase().replaceAll("\\", "/"))
  );
}

const NEEDS_APPROVAL =
  "this file may hold secrets and needs the user's approval, which was not given; ask the user to allow it, or to set permissions.envFiles to allow";

const REFUSALS = {
  deny: "this file may hold secrets and permissions.envFiles is set to deny, so it cannot be read or changed",
  never:
    "this file may hold secrets and the user chose Never for secret files; ask them to set permissions.envFiles to allow to change that",
  unanswered: NEEDS_APPROVAL,
  no: "the user refused this secret file; do not retry it unless they say so",
} as const;

const CHOICES = ["Yes", "No", "Always", "Never"] as const;

type Ask = (
  spec: PluginHostDialogAsk,
  signal?: AbortSignal,
) => Promise<PluginHostDialogValue | "cancelled">;

export interface EnvFileGate {
  /** A reason to refuse the secret file at `path` (shown to the model), or undefined to let it through. */
  check(path: string, signal?: AbortSignal): Promise<string | undefined>;
}

/**
 * Decides whether the file tools may open a secret file. `permissions.envFiles` allow/deny decide
 * outright; otherwise a remembered Always/Never decides, and only then is the person asked. Asks run
 * one at a time, so calls that overlap never stack cards and a remembered answer spares the rest.
 */
export function createEnvFileGate(
  options: {
    readonly ask?: Ask;
    /** The folder the person works in: a file inside it is named from there, any other by its whole path. */
    readonly workspace?: string;
    readonly mode?: () => EnvFilesMode;
    readonly store?: () => EnvFileStore | undefined;
  } = {},
): EnvFileGate {
  const { ask, workspace } = options;
  const currentMode = options.mode ?? (() => mode);
  const currentStore = options.store ?? (() => store);
  let queue: Promise<unknown> = Promise.resolve();
  // A withdrawn card means the run was stopped: calls still queued must not open another.
  let withdrawn = false;
  const decide = async (path: string, signal?: AbortSignal): Promise<string | undefined> => {
    const setting = currentMode();
    if (setting === "allow") return undefined;
    if (setting === "deny") return REFUSALS.deny;
    const remembered = currentStore()?.read();
    if (remembered === "always") return undefined;
    if (remembered === "never") return REFUSALS.never;
    if (ask === undefined || withdrawn || signal?.aborted) return REFUSALS.unanswered;
    const file =
      workspace !== undefined && inside(workspace, path)
        ? relative(workspace, path).split(sep).join("/")
        : path;
    const answer = await askInFull(
      {
        kind: "dialog.ask",
        dialog: "select",
        title: "Open a secret file?",
        message: `The agent wants to open ${showForApproval(file)}, which may hold secrets.`,
        options: [
          { label: "Yes", description: "This once" },
          { label: "No", description: "Refuse this call" },
          { label: "Always", description: "Allow secret files from now on" },
          { label: "Never", description: "Refuse secret files from now on" },
        ],
      },
      (card) => ask(card, signal),
    );
    if (answer === "cancelled") withdrawn = true;
    if (answer === "refused") return REFUSALS.no;
    if (answer === "cancelled" || answer.outcome !== "answered") return REFUSALS.unanswered;
    const choice = CHOICES.find((label) => label === answer.selected[0]);
    if (choice === "Yes") return undefined;
    if (choice === "Always" || choice === "Never") {
      try {
        currentStore()?.write(choice === "Always" ? "always" : "never");
      } catch {
        // Not remembered: this call still follows the answer, the next one asks again.
      }
      return choice === "Always" ? undefined : REFUSALS.never;
    }
    return choice === "No" ? REFUSALS.no : REFUSALS.unanswered;
  };
  return {
    check(path, signal) {
      if (!isEnvFile(path)) return Promise.resolve(undefined);
      const result = queue.then(() => decide(path, signal));
      queue = result.catch(() => undefined);
      return result;
    },
  };
}
