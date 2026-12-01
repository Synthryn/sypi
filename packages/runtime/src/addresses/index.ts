import type { JobManager } from "../commands/jobs.ts";
import {
  docsKind,
  gitKind,
  helpKind,
  pluginsKind,
  rulesKind,
  settingsKind,
  skillsKind,
  type PluginInfo,
} from "./kinds-info.ts";
import { jobsKind, outKind, type ArtifactStore } from "./kinds-runtime.ts";
import {
  agentsKind,
  sessionKind,
  type AgentInbox,
  type AgentsPort,
  type SessionsPort,
} from "./kinds-session.ts";
import { AddressRuntime, type PluginAddressPort } from "./runtime.ts";

export interface AddressPorts {
  readonly jobs: JobManager;
  readonly artifacts: ArtifactStore;
  readonly docsDirectory: string | undefined;
  readonly agents: AgentsPort;
  readonly inbox: AgentInbox;
  readonly sessions: SessionsPort;
  readonly plugins: () => readonly PluginInfo[];
  readonly pluginKinds?: () => PluginAddressPort | undefined;
}

/** Every core kind, registered on one router over the stores the service hands in. */
export function createAddressRuntime(ports: AddressPorts): AddressRuntime {
  const router: AddressRuntime = new AddressRuntime([], ports.pluginKinds);
  return router
    .register(agentsKind(ports.agents, ports.inbox))
    .register(sessionKind(ports.sessions))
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
