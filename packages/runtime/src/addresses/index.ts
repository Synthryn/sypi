import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { JobManager } from "../commands/jobs.ts";
import { gitKind } from "./kind-git.ts";
import { jobsKind } from "./kind-jobs.ts";
import { skillsKind } from "./kind-skills.ts";
import {
  docsKind,
  helpKind,
  pluginsKind,
  rulesKind,
  type HelpTool,
  type PluginInfo,
} from "./kinds-info.ts";
import { mcpKind, type McpPort } from "./kinds-mcp.ts";
import { replyKind } from "./kinds-reply.ts";
import { outKind, type ArtifactStore } from "./kinds-runtime.ts";
import { settingsKind, type SettingsChangePort } from "./kinds-settings.ts";
import {
  agentsKind,
  sessionKind,
  type AgentInbox,
  type AgentsPort,
  type SessionsPort,
} from "./kinds-session.ts";
import {
  attachmentsKind,
  historyKind,
  type AttachmentsPort,
  type HistoryPort,
} from "./kinds-history.ts";
import { AddressRuntime, type PluginAddressPort } from "./runtime.ts";
import type { AddressRun } from "./types.ts";

/** What a run may post when the person's setting has not been pushed yet. */
export const DEFAULT_REPLIES_PER_MINUTE = 6;

export interface AddressPorts {
  readonly jobs: JobManager;
  readonly artifacts: ArtifactStore;
  readonly docsDirectory: string | undefined;
  readonly agents: AgentsPort;
  readonly inbox: AgentInbox;
  readonly sessions: SessionsPort;
  readonly history: HistoryPort;
  readonly attachments: AttachmentsPort;
  /** The plugins as the run's profile sees them. */
  readonly plugins: (profileId: string) => readonly PluginInfo[];
  readonly pluginKinds?: () => PluginAddressPort | undefined;
  /** Present when this runtime can put a settings change to the person. */
  readonly settingsChange?: SettingsChangePort;
  /** Present when this runtime holds MCP connections. */
  readonly mcp?: McpPort;
  /** Replies a run may post a minute (the person's setting); 0 turns `@reply` off. */
  /** The tools `@help/<tool>` explains. */
  readonly helpTools?: (run: AddressRun) => readonly HelpTool[];
  readonly replyPerMinute?: () => number;
}

/** Every core kind, registered on one router over the stores the service hands in. */
export function createAddressRuntime(ports: AddressPorts): AddressRuntime {
  const router: AddressRuntime = new AddressRuntime([], ports.pluginKinds);
  return router
    .register(agentsKind(ports.agents, ports.inbox))
    .register(sessionKind(ports.sessions))
    .register(historyKind(ports.history))
    .register(attachmentsKind(ports.attachments))
    .register(outKind(ports.artifacts))
    .register(jobsKind(ports.jobs))
    .register(pluginsKind(ports.plugins))
    .register(settingsKind(ports.settingsChange))
    .register(docsKind(ports.docsDirectory))
    .register(skillsKind())
    .register(rulesKind())
    .register(gitKind())
    .register(replyKind(ports.replyPerMinute ?? (() => DEFAULT_REPLIES_PER_MINUTE)))
    .register(mcpKind(ports.mcp))
    .register(
      helpKind((run) => router.describe(run), {
        ...(ports.helpTools === undefined ? {} : { tools: ports.helpTools }),
        reference: () =>
          ports.docsDirectory === undefined
            ? Promise.resolve(undefined)
            : readFile(join(ports.docsDirectory, "addresses.md"), "utf8").catch(() => undefined),
      }),
    );
}
