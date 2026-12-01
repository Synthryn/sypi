import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { assertContained, extractTgz, fetchVerified } from "./artifacts.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import {
  PROVISION_LIMITS,
  parseProvisionPlan,
  planDigest,
  type ProvisionPlan,
  type ProvisionStep,
} from "./plan.ts";

const RECEIPT = ".sypi-provision.json";
const SAFE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

interface ProvisionerOptions {
  /** SyPi-owned directory; created owner-only. Nothing outside it is ever written. */
  readonly root: string;
  readonly fetcher?: typeof fetch;
  readonly gitExecutable?: string;
  /** Extra `git -c key=value` entries (mirrors, test transports). Defaults to https only. */
  readonly gitConfig?: readonly string[];
}

interface ProvisionApproval {
  /** Digest of the plan the user was shown; it must equal the plan being executed. */
  readonly planDigest: string;
}

export interface InstalledRuntime {
  readonly kind: string;
  readonly version: string;
  readonly directory: string;
  /** Absolute path of the runtime's declared entry executable. */
  readonly entry: string;
  readonly planDigest: string;
}

interface Receipt {
  readonly kind: string;
  readonly version: string;
  readonly entry: string;
  readonly planDigest: string;
}

async function run(
  command: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: Record<string, string>;
    timeoutMs: number;
    signal: AbortSignal | undefined;
  },
): Promise<void> {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let output = 0;
  const count = (chunk: Buffer) => {
    output += chunk.length;
    if (output > PROVISION_LIMITS.scriptOutputBytes * 16) kill();
  };
  const kill = () => {
    try {
      if (child.pid !== undefined && process.platform !== "win32")
        process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      // Already exited.
    }
  };
  child.stdout.on("data", count);
  child.stderr.on("data", count);
  const timer = setTimeout(kill, options.timeoutMs);
  options.signal?.addEventListener("abort", kill, { once: true });
  try {
    // The configured TS lib predates Promise.withResolvers.
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    options.signal?.throwIfAborted();
    if (code !== 0) throw new Error(`Provisioning command failed (exit ${String(code)})`);
    if (output > PROVISION_LIMITS.scriptOutputBytes * 16)
      throw new Error("Provisioning command produced too much output");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", kill);
    kill();
  }
}

/** Pinned, approved, atomic provisioning of runtimes into one SyPi-owned directory. */
export class RuntimeProvisioner {
  readonly root: string;
  readonly #fetcher: typeof fetch;
  readonly #git: string;
  readonly #gitConfig: readonly string[];
  readonly #active = new Map<string, Promise<unknown>>();
  constructor(options: ProvisionerOptions) {
    this.root = options.root;
    this.#fetcher = options.fetcher ?? fetch;
    this.#git = options.gitExecutable ?? "git";
    this.#gitConfig = options.gitConfig ?? [];
  }

  directory(kind: string, version: string): string {
    return join(this.root, kind, version);
  }

  /** Runtimes whose receipt and entry are intact; anything else is treated as absent. */
  installed(): InstalledRuntime[] {
    const result: InstalledRuntime[] = [];
    if (!existsSync(this.root)) return result;
    for (const kind of readdirSync(this.root).filter((name) => !name.startsWith("."))) {
      const kindDirectory = join(this.root, kind);
      if (!lstatSync(kindDirectory).isDirectory()) continue;
      for (const version of readdirSync(kindDirectory)) {
        const found = this.#read(kind, version);
        if (found) result.push(found);
      }
    }
    return result;
  }

  #read(kind: string, version: string): InstalledRuntime | undefined {
    const directory = this.directory(kind, version);
    try {
      const receipt: unknown = JSON.parse(readFileSync(join(directory, RECEIPT), "utf8"));
      if (
        !isRecord(receipt) ||
        receipt["kind"] !== kind ||
        receipt["version"] !== version ||
        typeof receipt["entry"] !== "string" ||
        typeof receipt["planDigest"] !== "string"
      )
        return undefined;
      const entry = join(directory, receipt["entry"]);
      if (!lstatSync(entry).isFile()) return undefined;
      return { kind, version, directory, entry, planDigest: receipt["planDigest"] };
    } catch {
      return undefined;
    }
  }

  async provision(
    input: ProvisionPlan,
    approval: ProvisionApproval | undefined,
    signal?: AbortSignal,
  ): Promise<InstalledRuntime> {
    const plan = parseProvisionPlan(input);
    const digest = planDigest(plan);
    if (approval?.planDigest !== digest)
      throw new Error("Provisioning requires approval of this exact plan");
    const key = `${plan.kind}/${plan.version}`;
    const previous = this.#active.get(key);
    const work = (async () => {
      await previous?.catch(() => undefined);
      return this.#provision(plan, digest, signal);
    })();
    this.#active.set(key, work);
    try {
      return await work;
    } finally {
      if (this.#active.get(key) === work) this.#active.delete(key);
    }
  }

  async #provision(
    plan: ProvisionPlan,
    digest: string,
    signal: AbortSignal | undefined,
  ): Promise<InstalledRuntime> {
    signal?.throwIfAborted();
    const existing = this.#read(plan.kind, plan.version);
    if (existing?.planDigest === digest) return existing;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const staging = mkdtempSync(join(this.root, ".staging-"));
    const runtime = join(staging, "runtime");
    const scratch = join(staging, "scratch");
    mkdirSync(runtime, { mode: 0o700 });
    mkdirSync(scratch, { mode: 0o700 });
    try {
      for (const [index, step] of plan.steps.entries()) {
        signal?.throwIfAborted();
        await this.#step(step, index, runtime, scratch, signal);
        assertContained(runtime);
      }
      const entry = join(runtime, plan.entry);
      if (!existsSync(entry) || !lstatSync(entry).isFile())
        throw new Error("Provisioned runtime does not contain its declared entry");
      chmodSync(entry, 0o755);
      const receipt: Receipt = {
        kind: plan.kind,
        version: plan.version,
        entry: plan.entry,
        planDigest: digest,
      };
      writeFileSync(join(runtime, RECEIPT), JSON.stringify(receipt), { mode: 0o600 });
      // Last cancellation point: after the swap the new runtime is committed.
      signal?.throwIfAborted();
      this.#publish(plan, runtime, staging);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    const installed = this.#read(plan.kind, plan.version);
    if (!installed) throw new Error("Provisioned runtime failed verification after publication");
    return installed;
  }

  #publish(plan: ProvisionPlan, runtime: string, staging: string): void {
    const target = this.directory(plan.kind, plan.version);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const displaced = join(staging, "previous");
    const hadPrevious = existsSync(target);
    if (hadPrevious) renameSync(target, displaced);
    try {
      renameSync(runtime, target);
    } catch (error) {
      if (hadPrevious) renameSync(displaced, target);
      throw error;
    }
  }

  async #step(
    step: ProvisionStep,
    index: number,
    runtime: string,
    scratch: string,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const file = join(scratch, `artifact-${index}`);
    if (step.adapter === "download" || step.adapter === "npm") {
      const isNpm = step.adapter === "npm";
      const url = isNpm
        ? `${step.registry}/${step.name}/-/${step.name.split("/").pop()}-${step.version}.tgz`
        : step.artifact.url;
      await fetchVerified(
        this.#fetcher,
        url,
        isNpm
          ? {
              algorithm: "sha512",
              digest: step.integrity.slice("sha512-".length),
              encoding: "base64",
              size: step.size,
            }
          : {
              algorithm: "sha256",
              digest: step.artifact.sha256,
              encoding: "hex",
              size: step.artifact.size,
            },
        file,
        signal,
      );
      const destination = join(runtime, step.path);
      if (step.adapter === "download" && step.archive === "none") {
        mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
        renameSync(file, destination);
      } else {
        mkdirSync(destination, { recursive: true, mode: 0o700 });
        await extractTgz(
          file,
          destination,
          isNpm ? 1 : step.adapter === "download" ? step.stripComponents : 0,
        );
      }
    } else if (step.adapter === "git") {
      await this.#gitCheckout(step.url, step.commit, join(runtime, step.path), scratch, signal);
    } else {
      await fetchVerified(
        this.#fetcher,
        step.script.url,
        {
          algorithm: "sha256",
          digest: step.script.sha256,
          encoding: "hex",
          size: step.script.size,
        },
        file,
        signal,
      );
      await run(step.interpreter === "node" ? process.execPath : "/bin/sh", [file, ...step.args], {
        cwd: runtime,
        env: {
          PATH: SAFE_PATH,
          HOME: scratch,
          TMPDIR: scratch,
          SYPI_PROVISION_DEST: runtime,
        },
        timeoutMs: step.timeoutMs,
        signal,
      });
      for (const path of step.produces)
        if (!existsSync(join(runtime, path)))
          throw new Error("Provisioning script did not produce its output");
    }
  }

  async #gitCheckout(
    url: string,
    commit: string,
    destination: string,
    scratch: string,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    mkdirSync(destination, { recursive: true, mode: 0o700 });
    const env = {
      PATH: SAFE_PATH,
      HOME: scratch,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "/usr/bin/false",
    };
    const git = async (...args: string[]) =>
      run(
        this.#git,
        [
          "-c",
          "protocol.allow=never",
          "-c",
          "protocol.https.allow=always",
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "transfer.fsckObjects=true",
          "-c",
          "submodule.recurse=false",
          ...this.#gitConfig.flatMap((entry) => ["-c", entry]),
          ...args,
        ],
        { cwd: destination, env, timeoutMs: 300_000, signal },
      );
    await git("init", "--quiet");
    await git("fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", url, commit);
    await git("checkout", "--quiet", "--detach", "FETCH_HEAD");
    const head = join(destination, ".git", "HEAD");
    if (readFileSync(head, "utf8").trim() !== commit)
      throw new Error("Fetched Git commit does not match the pinned commit");
    rmSync(join(destination, ".git"), { recursive: true, force: true });
  }
}
