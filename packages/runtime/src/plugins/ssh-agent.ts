import { isAbsolute } from "node:path";

/** The one plugin the user's SSH agent socket is offered to. */
export const SSH_HOSTS_PACKAGE = { origin: "local:sypi-ssh-hosts", id: "ssh-hosts" } as const;

/**
 * The runtime's own agent socket, as the one variable the ssh-hosts plugin is given. It is only an
 * offer: the plugin hands it to ssh after the user turns "Use my SSH agent" on in /ssh.
 */
export function offeredSshAgent(
  env: Readonly<Record<string, string | undefined>>,
): { readonly SYPI_PLUGIN_SSH_AUTH_SOCK: string } | Record<string, never> {
  const socket = env["SSH_AUTH_SOCK"];
  return socket !== undefined && isAbsolute(socket) && !socket.includes("\0")
    ? { SYPI_PLUGIN_SSH_AUTH_SOCK: socket }
    : {};
}
