// Loaded by the entry point before anything else, so it must stay free of imports.
let held: string | undefined;

/**
 * Takes the host's resume token out of the environment, so that no program SyPi starts (the runtime,
 * git, the agent's commands) inherits it. Only this process keeps it, to sign resume records with.
 */
export function takeResumeToken(env: NodeJS.ProcessEnv = process.env): void {
  const value = env["OSC7577_TOKEN"];
  delete env["OSC7577_TOKEN"];
  if (value) held = value;
}

export const resumeToken = (): string | undefined => held;

/** The one child that gets the token back: SyPi itself, started again by `/restart`. */
export const resumeTokenEnv = (): NodeJS.ProcessEnv =>
  held === undefined ? {} : { OSC7577_TOKEN: held };
