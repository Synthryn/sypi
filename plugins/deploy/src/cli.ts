import { spawn } from "node:child_process";
import { delimiter } from "node:path";
import type { Configuration } from "./config.ts";
import { locate } from "./detect.ts";
import { DeployError } from "./models.ts";

export type Cli = (args: readonly string[]) => Promise<string>;

/** Runs the Fly CLI with no shell until it exits or the timeout passes; returns what it printed. */
export function flyCli(config: Configuration, signal?: AbortSignal): Cli {
  return (args) => {
    const program = locate(config.flyCommand);
    if (program === undefined)
      return Promise.reject(
        new DeployError(
          `The Fly CLI is not installed (${config.flyCommand}). Install flyctl or set flyCommand in the package settings; nothing is downloaded.`,
        ),
      );
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const child = spawn(program, [...args], {
      env: { ...process.env, PATH: process.env["PATH"] ?? ["/usr/bin", "/bin"].join(delimiter) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let stopped: string | undefined;
    const stop = (why: string) => {
      stopped ??= why;
      child.kill("SIGKILL");
    };
    const limit = config.cliTimeoutSeconds * 1000;
    const timer = setTimeout(() => stop(`fly ran over ${limit / 1000} s and was stopped`), limit);
    const abort = () => stop("fly was cancelled");
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    const keep = (piece: Buffer) => {
      out = (out + piece.toString("utf8")).slice(-4000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new DeployError(`fly could not start: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (stopped !== undefined)
        reject(
          new DeployError(`${stopped}; the deploy may have gone through, check the releases.`),
        );
      else if (code !== 0)
        reject(
          new DeployError(
            `fly ${args.slice(0, 1).join(" ")} failed (exit ${code}): ${out.trim().slice(-600)}`,
          ),
        );
      else resolve(out);
    });
    return promise;
  };
}
