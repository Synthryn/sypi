import { spawn } from "node:child_process";

export interface Inhibitor {
  stop(): void;
}
/** Starts the program; `failed` hears why it could not run. */
export type Start = (argv: readonly string[], failed: (reason: string) => void) => Inhibitor;

/**
 * The exact command that holds the system awake until process `pid` is gone, or undefined where
 * there is none. Both tie their lifetime to `pid`, so a crashed or removed plugin releases the hold.
 */
export function inhibitorArgv(platform: string, pid: number): readonly string[] | undefined {
  if (platform === "darwin") return ["/usr/bin/caffeinate", "-i", "-w", String(pid)];
  if (platform === "linux")
    return [
      "/usr/bin/systemd-inhibit",
      "--what=idle",
      "--who=SyPi keep-awake",
      "--why=A SyPi run is active",
      "--mode=block",
      "/usr/bin/tail",
      `--pid=${pid}`,
      "-f",
      "/dev/null",
    ];
  return undefined;
}

/** Runs `argv` directly (no shell, no inherited streams). */
export const start: Start = (argv, failed) => {
  const [program = "", ...rest] = argv;
  const child = spawn(program, rest, { stdio: "ignore", shell: false });
  child.on("error", (error) => failed(`could not run ${program}: ${error.message}`));
  child.unref();
  return { stop: () => void child.kill("SIGTERM") };
};
