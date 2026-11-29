/** A terminal reached over SSH or mosh has no browser on the machine the person is at. */
const REMOTE_VARIABLES = ["SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT", "MOSH_CONNECTION"] as const;

export const remoteTerminal = (): boolean => REMOTE_VARIABLES.some((name) => process.env[name]);
