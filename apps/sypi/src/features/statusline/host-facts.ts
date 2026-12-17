import { hostname } from "node:os";
import { hostSegments, isRemote, useTerminalEnvironment } from "../environment/host.ts";
import { useEnvironment } from "../../theme/context.tsx";

/** What the host segment joins: this machine (unless the window is a remote one), then ssh, mosh and the multiplexer. */
export function useHostFacts(): readonly string[] {
  const { config } = useEnvironment();
  const terminal = useTerminalEnvironment();
  const machine = hostname();
  // Over SSH the label already names this machine; otherwise the segment starts with it.
  return [
    ...(isRemote(terminal)
      ? []
      : [config.statusline.localHost || (machine.split(".")[0] ?? machine)]),
    ...hostSegments(terminal, machine, config.environment.sshLabel),
  ];
}
