import type { Writable } from "node:stream";

/** Set on a runtime whose credentials arrive on stdin instead of in its environment. */
const HANDOVER_MARK = "SYPI_CREDENTIALS_ON_STDIN";
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE/iu;
/** `scheme://user:password@host`, as in a proxy or database URL. */
const URL_PASSWORD = /:\/\/[^/\s:@]*:[^/\s@]+@/u;

/**
 * A process's starting environment stays readable for its whole life (`/proc/<pid>/environ`,
 * `ps eww`), by any command of the same user. So a runtime is started without the variables that
 * carry credentials and is handed them on stdin: they exist only in its memory.
 */
export function withholdCredentials(source: NodeJS.ProcessEnv): {
  readonly env: NodeJS.ProcessEnv;
  send(stdin: Writable | null): void;
} {
  const env: NodeJS.ProcessEnv = { [HANDOVER_MARK]: "1" };
  const held: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (CREDENTIAL_NAME.test(name) || URL_PASSWORD.test(value)) held[name] = value;
    else env[name] = value;
  }
  return {
    env,
    send(stdin) {
      // A runtime that dies before reading reports that itself; the broken pipe adds nothing.
      stdin?.on("error", () => {});
      stdin?.end(JSON.stringify(held));
    },
  };
}

/** The runtime's side: put the withheld variables back before anything reads the environment. */
export async function receiveCredentials(): Promise<void> {
  if (process.env[HANDOVER_MARK] !== "1") return;
  process.env[HANDOVER_MARK] = "";
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
  Object.assign(process.env, JSON.parse(text) as Record<string, string>);
}
