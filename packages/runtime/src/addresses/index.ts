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

/** Every core kind over the stores the service hands in. */
export function createAddressRuntime(ports: AddressPorts): AddressRuntime {
  return new AddressRuntime(
    [
      agentsKind(ports.agents, ports.inbox),
      sessionKind(ports.sessions),
      outKind(ports.artifacts),
      jobsKind(ports.jobs),
      pluginsKind(ports.plugins),
      settingsKind(),
      docsKind(ports.docsDirectory),
      skillsKind(),
      rulesKind(),
      gitKind(),
      helpKind((run) => ports.pluginKinds?.()?.kinds(run) ?? []),
    ],
    ports.pluginKinds,
  );
}
