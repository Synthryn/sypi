/**
 * Trusted host bindings for the subagent adapter. Extension surfaces import
 * this one seam instead of reaching into host-private core modules.
 */
import { createSubagentAdapterHost, type SubagentAdapterHost } from "@synthryn/sypi-coding-agent";
import {
  activeProfile,
  DEFAULT_PROFILE,
  listProfiles,
  resolveProfile,
} from "../../core/profile.ts";
import { projectDir } from "../../core/paths.ts";
import { mountBoard, pickValue } from "../../core/tui/board.ts";
import { runForm } from "../../core/tui/form.ts";
import { boundTheme, span, type StyledText } from "../../core/tui/span.ts";
import { keyValue, type KeyValueRow } from "../../core/tui/keyvalue.ts";
import { progressList, spinnerFrame, type ProgressRowInput } from "../../core/tui/progress.ts";
import { strArg } from "../../core/toolcard.ts";
import { describeCatalogMiss, resolveModel } from "../../core/catalog.ts";
import type { AgentDef } from "../../core/subagents/index.ts";

export { activeProfile, DEFAULT_PROFILE, listProfiles, resolveProfile };
export { projectDir };
export { mountBoard, pickValue };
export { runForm };
export { boundTheme, span };
export type { StyledText };
export { keyValue };
export type { KeyValueRow };
export { progressList, spinnerFrame };
export type { ProgressRowInput };
export { strArg };
export * from "../../core/subagents/index.ts";

export type SubagentHost = SubagentAdapterHost<
  { readonly name: string },
  ReadonlyMap<string, AgentDef>,
  typeof mountBoard,
  typeof runForm,
  unknown,
  unknown
>;

/** Build one package-owned adapter host from trusted roster/profile/path policy. */
export function createSubagentHost<TToolCard, TRender>(
  toolCard: TToolCard,
  render: TRender,
): SubagentAdapterHost<
  { readonly name: string },
  ReadonlyMap<string, AgentDef>,
  typeof mountBoard,
  typeof runForm,
  TToolCard,
  TRender
> {
  return createSubagentAdapterHost({
    resolveProfile: (cwd, projectTrusted) => ({ name: activeProfile(cwd, projectTrusted) }),
    resolveRoster: (cwd, projectTrusted) => loadAllDefs(cwd, projectTrusted),
    projectPath: projectDir,
    surface: { board: mountBoard, form: runForm, toolCard, render },
  });
}

/** Deferred catalog lookup keeps the shipped catalog off the normal startup path. */
export async function describeUnresolvedSubagentModel(reference: string): Promise<string> {
  const result = await resolveModel(reference);
  return result.found
    ? `model ${reference} known to ${result.source} but not registered`
    : describeCatalogMiss(result);
}
