import type { RouteStatus } from "../_shared/chat-provider.ts";

/**
 * A provider that runs a vendor's own agent as a local process and talks to it over the Agent
 * Client Protocol. No request goes to the vendor from SyPi and no vendor credential is held by SyPi.
 */
export interface AgentProviderDescriptor {
  readonly id: string;
  readonly label: string;
  readonly kind: "acp";
  readonly status: RouteStatus;
  readonly quirks: readonly string[];
}

/** Google's official Antigravity agent, run unmodified and signed in through its own sign-in. */
export const antigravityProvider: AgentProviderDescriptor = {
  id: "antigravity",
  label: "Google Antigravity",
  kind: "acp",
  status: "offline-tested",
  quirks: [
    "WARNING: this runs Google's own Antigravity agent as a program on your machine. It edits files and runs commands itself in your working directory. SyPi decides only what the agent asks it; actions it does not ask about are shown after the fact.",
    "WARNING: the agent is downloaded only after you approve a release you were shown: its address, version, size and checksum.",
    "HINT: you sign in to Google inside the agent. SyPi never sees or stores Google credentials, and reads no usage or quota from Google.",
    "HINT: only the Gemini models your Antigravity plan includes are offered.",
  ],
};
