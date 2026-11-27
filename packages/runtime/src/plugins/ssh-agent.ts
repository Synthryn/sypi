import { isAbsolute } from "node:path";

/**
 * The runtime's own agent socket, as the one variable a package declaring `sshAgentSocket` is given. It is only an
 * offer: the package hands it to ssh after the user turns "Use my SSH agent" on in /ssh.
 */
export function offeredSshAgent(
  env: Readonly<Record<string, string | undefined>>,
): { readonly SYPI_PLUGIN_SSH_AUTH_SOCK: string } | Record<string, never> {
  const socket = env["SSH_AUTH_SOCK"];
  return socket !== undefined && isAbsolute(socket) && !socket.includes("\0")
    ? { SYPI_PLUGIN_SSH_AUTH_SOCK: socket }
    : {};
}
