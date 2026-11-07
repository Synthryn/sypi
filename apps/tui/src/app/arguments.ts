import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { CommandApprovalMode } from "../../../../packages/runtime/src/commands/command-approval.ts";
import type {
  CommandRisk,
  CommandReviewerSelection,
} from "../../../../packages/runtime/src/commands/command-review.ts";
import type { RuntimeCommandPolicy } from "../../../../packages/runtime/src/main.ts";
import type { ManagedFileUserPolicy } from "../../../../packages/runtime/src/tools/managed-files.ts";
import type { WorkspaceShortcutOptions, WorkspaceUiOptions } from "./client-app.tsx";
import type { PresentationMode } from "../presentation/select.ts";

// The command line's parse-only half. It loads without the client, so the runtime launch can
// validate the arguments before it starts anything.

export interface ParsedApplicationCommand extends WorkspaceUiOptions {
  readonly presentation: PresentationMode;
  readonly runtime:
    | {
        readonly stateDirectory: string;
        readonly workspaceDirectory: string;
        readonly grants?: ManagedFileUserPolicy["grants"];
        readonly commandPolicy?: RuntimeCommandPolicy;
      }
    | { readonly socketPath: string; readonly userCredentialPath: string };
  readonly fixtureProvider: boolean;
}

function validGrantDirectory(value: string): boolean {
  if (isAbsolute(value) || value.includes("\0")) return false;
  if (value === ".") return true;
  return value.split(/[\\/]/u).every((part) => part.length > 0 && part !== "." && part !== "..");
}

/** Parses the command line; `validateShortcuts` rejects shortcut options the workspace cannot bind. */
export function parseArguments(
  args: readonly string[],
  validateShortcuts: (shortcuts: WorkspaceShortcutOptions) => void,
): ParsedApplicationCommand {
  const presentation = parsePresentationArguments(args);
  let stateDirectory: string | undefined;
  let workspaceDirectory = process.cwd();
  let grantDirectory: string | undefined;
  let writeDirectory: string | undefined;
  let socketPath: string | undefined;
  let userCredentialPath: string | undefined;
  let fixtureProvider = false;
  let submitKey: WorkspaceUiOptions["submitKey"];
  let stopContinueKey: string | undefined;
  let searchKey: string | undefined;
  let composerHeight: number | undefined;
  const commandExecutables: string[] = [];
  let commandMode: CommandApprovalMode | undefined;
  let reviewerProvider: CommandReviewerSelection["providerReference"] | undefined;
  let reviewerModel: string | undefined;
  let reviewerCredential: string | undefined;
  let reviewMaximumRisk: CommandRisk | undefined;
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    const value = args[index + 1];
    if (option === "--ui") {
      index++;
    } else if (option === "--stop-continue-key") {
      if (stopContinueKey !== undefined || !value || value.startsWith("--"))
        throw new Error("--stop-continue-key requires one keymap shortcut");
      stopContinueKey = value;
      index++;
    } else if (option === "--composer-max-rows") {
      if (composerHeight !== undefined || !value || value.startsWith("--"))
        throw new Error("--composer-max-rows requires one positive safe integer");
      composerHeight = composerMaximumRows(Number(value));
      index++;
    } else if (option === "--search-key") {
      if (searchKey !== undefined || !value || value.startsWith("--"))
        throw new Error("--search-key requires one keymap shortcut");
      searchKey = value;
      index++;
    } else if (option === "--submit-key") {
      if (submitKey !== undefined) throw new Error("--submit-key may be specified only once");
      if (!value || value.startsWith("--"))
        throw new Error("--submit-key requires exactly one value: enter or control-enter");
      if (value !== "enter" && value !== "control-enter")
        throw new Error("--submit-key must be enter or control-enter");
      submitKey = value;
      index++;
    } else if (option === "--state-directory" && value) {
      stateDirectory = resolve(value);
      index++;
    } else if (option === "--workspace" && value) {
      workspaceDirectory = resolve(value);
      index++;
    } else if (option === "--allow-files" && value && !value.startsWith("--")) {
      if (!validGrantDirectory(value))
        throw new Error("--allow-files must be a relative workspace directory");
      grantDirectory = value;
      index++;
    } else if (option === "--allow-file-writes" && value && !value.startsWith("--")) {
      if (!validGrantDirectory(value))
        throw new Error("--allow-file-writes must be a relative workspace directory");
      writeDirectory = value;
      index++;
    } else if (option === "--allow-command" && value && !value.startsWith("--")) {
      if (!isAbsolute(value) || value.includes("\0"))
        throw new Error("--allow-command must be an absolute executable path");
      commandExecutables.push(realpathSync(value));
      index++;
    } else if (option === "--command-approval" && value && !value.startsWith("--")) {
      if (value !== "always-ask" && value !== "auto-approve" && value !== "approve-all")
        throw new Error("--command-approval must be always-ask, auto-approve, or approve-all");
      commandMode = value;
      index++;
    } else if (option === "--command-reviewer-provider" && value && !value.startsWith("--")) {
      if (
        value !== "anthropic-messages" &&
        value !== "google-generate-content" &&
        value !== "openai-responses"
      ) {
        throw new Error("--command-reviewer-provider is unsupported");
      }
      reviewerProvider = value;
      index++;
    } else if (option === "--command-reviewer-model" && value && !value.startsWith("--")) {
      reviewerModel = value;
      index++;
    } else if (option === "--command-reviewer-credential" && value && !value.startsWith("--")) {
      reviewerCredential = value;
      index++;
    } else if (option === "--command-reviewer-maximum-risk" && value && !value.startsWith("--")) {
      if (value !== "low" && value !== "moderate" && value !== "high" && value !== "critical")
        throw new Error("--command-reviewer-maximum-risk is unsupported");
      reviewMaximumRisk = value;
      index++;
    } else if (option === "--socket-path" && value) {
      socketPath = resolve(value);
      index++;
    } else if (option === "--user-credential" && value) {
      userCredentialPath = resolve(value);
      index++;
    } else if (option === "--fixture-provider") {
      fixtureProvider = true;
    } else {
      throw new Error(
        "usage: node dist/apps/tui/src/main.js --state-directory <pre-created-private-dir> [--ui full|minimal] [--submit-key enter|control-enter] [--composer-max-rows <positive-integer>] [--search-key <shortcut>] [--stop-continue-key <shortcut>] [--workspace <dir>] [--allow-files <relative-dir>] [--allow-file-writes <relative-dir>] [--allow-command <absolute-executable>] [--command-approval always-ask|auto-approve|approve-all] [--command-reviewer-provider <provider> --command-reviewer-model <model> --command-reviewer-credential <reference> [--command-reviewer-maximum-risk low|moderate|high|critical]] [--fixture-provider] OR --socket-path <runtime.sock> --user-credential <runtime-user.token> [--ui full|minimal] [--submit-key enter|control-enter] [--composer-max-rows <positive-integer>] [--search-key <shortcut>] [--stop-continue-key <shortcut>]",
      );
    }
  }
  validateShortcuts({
    ...(stopContinueKey === undefined ? {} : { stopContinueKey }),
    ...(searchKey === undefined ? {} : { searchKey }),
  });
  if (socketPath || userCredentialPath) {
    if (
      !socketPath ||
      !userCredentialPath ||
      stateDirectory ||
      grantDirectory ||
      writeDirectory ||
      commandExecutables.length > 0 ||
      commandMode !== undefined ||
      reviewerProvider !== undefined ||
      reviewerModel !== undefined ||
      reviewerCredential !== undefined ||
      reviewMaximumRisk !== undefined ||
      fixtureProvider
    )
      throw new Error(
        "attach mode requires both socket and user credential paths, without runtime options",
      );
    return {
      presentation,
      ...(submitKey === undefined ? {} : { submitKey }),
      ...(stopContinueKey === undefined ? {} : { stopContinueKey }),
      ...(searchKey === undefined ? {} : { searchKey }),
      ...(composerHeight === undefined ? {} : { composerHeight }),
      runtime: { socketPath, userCredentialPath },
      fixtureProvider: false,
    };
  }
  if (!stateDirectory)
    throw new Error(
      "--state-directory is required; create it with mode 0700 outside the workspace",
    );
  const grants = [
    ...(grantDirectory === undefined
      ? []
      : [
          {
            id: "user-selected-workspace-files",
            directory: grantDirectory,
            operations: ["read", "edit"] as const,
          },
        ]),
    ...(writeDirectory === undefined
      ? []
      : [
          {
            id: "user-selected-file-writes",
            directory: writeDirectory,
            operations: ["write"] as const,
          },
        ]),
  ];
  const anyReviewerSetting =
    reviewerProvider !== undefined ||
    reviewerModel !== undefined ||
    reviewerCredential !== undefined;
  if (
    anyReviewerSetting &&
    (!reviewerProvider ||
      !reviewerModel ||
      !reviewerCredential ||
      reviewerModel.includes("\0") ||
      reviewerCredential.includes("\0"))
  ) {
    throw new Error(
      "command reviewer configuration requires provider, model, and credential reference",
    );
  }
  const commandPolicy: RuntimeCommandPolicy | undefined =
    commandExecutables.length === 0 &&
    commandMode === undefined &&
    !anyReviewerSetting &&
    reviewMaximumRisk === undefined
      ? undefined
      : {
          grants: commandExecutables.map((executable, index) => ({
            id: `command-${index + 1}`,
            executable,
            directory: ".",
          })),
          approval: {
            ...(commandMode === undefined ? {} : { mode: commandMode }),
            ...(anyReviewerSetting
              ? {
                  reviewer: {
                    backend: "chat-judge" as const,
                    providerReference:
                      reviewerProvider as CommandReviewerSelection["providerReference"],
                    credentialReference: reviewerCredential as string,
                    modelReference: reviewerModel as string,
                  },
                }
              : {}),
            ...(reviewMaximumRisk === undefined && !anyReviewerSetting
              ? {}
              : { criteria: { maximumRisk: reviewMaximumRisk ?? "moderate" } }),
          },
        };
  return {
    presentation,
    ...(submitKey === undefined ? {} : { submitKey }),
    ...(stopContinueKey === undefined ? {} : { stopContinueKey }),
    ...(searchKey === undefined ? {} : { searchKey }),
    ...(composerHeight === undefined ? {} : { composerHeight }),
    runtime: {
      stateDirectory,
      workspaceDirectory,
      ...(grants.length === 0 ? {} : { grants }),
      ...(commandPolicy === undefined ? {} : { commandPolicy }),
    },
    fixtureProvider,
  };
}

export function composerMaximumRows(rows = 3): number {
  if (!Number.isSafeInteger(rows) || rows < 1)
    throw new RangeError("--composer-max-rows requires a positive safe integer");
  return rows;
}

export function parsePresentationArguments(args: readonly string[]): PresentationMode {
  let selected: PresentationMode | undefined;
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== "--ui") continue;
    if (selected !== undefined) throw new Error("--ui may be specified only once");

    const value = args[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error("--ui requires exactly one value: full or minimal");
    if (value !== "full" && value !== "minimal") throw new Error("--ui must be full or minimal");
    selected = value;
    index++;
  }
  return selected ?? "full";
}
