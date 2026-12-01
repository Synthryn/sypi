import type { JobManager } from "../commands/jobs.ts";
import { gitKind } from "./kind-git.ts";
import { jobsKind } from "./kind-jobs.ts";
import { skillsKind } from "./kind-skills.ts";
import {
  docsKind,
  helpKind,
  pluginsKind,
  rulesKind,
  settingsKind,
  type PluginInfo,
} from "./kinds-info.ts";
import { outKind, type ArtifactStore } from "./kinds-runtime.ts";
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

export interface AddressPorts {
  readonly jobs: JobManager;
  readonly artifacts: ArtifactStore;
  readonly docsDirectory: string | undefined;
  readonly agents: AgentsPort;
  readonly inbox: AgentInbox;
  readonly sessions: SessionsPort;
  readonly history: HistoryPort;
  readonly attachments: AttachmentsPort;
  readonly plugins: () => readonly PluginInfo[];
  readonly pluginKinds?: () => PluginAddressPort | undefined;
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
    .register(settingsKind())
    .register(docsKind(ports.docsDirectory))
    .register(skillsKind())
    .register(rulesKind())
    .register(gitKind())
    .register(helpKind((run) => router.describe(run)));
}
