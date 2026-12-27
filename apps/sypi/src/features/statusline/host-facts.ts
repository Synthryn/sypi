import { hostname } from "node:os";
import { hostSegments, isRemote, useTerminalEnvironment } from "../environment/host.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { useEnvironment } from "../../theme/context.tsx";

/** A machine name as `statusline.machineName` shows it; empty when it is hidden. */
export function machineLabel(
  name: string,
  { machineName, ellipsis }: Pick<SypiConfig["statusline"], "machineName" | "ellipsis">,
): string {
  if (machineName === "full") return name;
  return machineName === "short" ? `${name.charAt(0)}${ellipsis}` : "";
}

/** What the host segment joins: this machine (unless the window is a remote one), then ssh, mosh and the multiplexer. */
export function useHostFacts(): readonly string[] {
  const { config } = useEnvironment();
  const terminal = useTerminalEnvironment();
  const machine = hostname();
  const sc = config.statusline;
  // Over SSH the label already names this machine; otherwise the segment starts with it.
  return [
    ...(isRemote(terminal)
      ? []
      : [machineLabel(sc.localHost || (machine.split(".")[0] ?? machine), sc)]),
    ...hostSegments(terminal, machineLabel(machine, sc), config.environment.sshLabel),
  ]
    .map((fact) => fact.trim())
    .filter((fact) => fact !== "");
}
