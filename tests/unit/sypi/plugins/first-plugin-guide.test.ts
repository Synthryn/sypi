import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import type {
  ContributionDescriptor,
  ContributionMode,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../helpers/plugin-activation.ts";
import { packFolder } from "../../../../apps/sypi/src/runtime/extensions-artifact.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginPresentationBackend } from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { PluginEffectLedger } from "../../../../packages/runtime/src/plugins/effects.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { stageLocalArtifact } from "../../../../packages/runtime/src/plugins/installer.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
// The bundler as a plugin of this repository has it; the root package does not depend on it.
const { buildSync } = createRequire(join(repository, "plugins/github/package.json"))("esbuild") as {
  buildSync: (options: object) => unknown;
};
const guide = readFileSync(join(repository, "docs/plugin-sdk.md"), "utf8");
const block = (file: string): string => {
  const found = new RegExp(`\`\`\`\\w+ file=${file}\\n([\\s\\S]*?)\`\`\``).exec(guide)?.[1];
  if (!found) throw new Error(`The guide has no ${file}`);
  return found;
};
/** The published package name, pointed at this checkout's SDK sources. */
const local = (source: string): string =>
  source.replaceAll(/"@synthryn\/sypi\/sdk\/(host|contributions)"/g, (_, entry: string) =>
    JSON.stringify(join(repository, `packages/plugin-sdk/src/${entry}.ts`)),
  );

it("the first-plugin guide's code installs, registers and draws its panel", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-guide-")));
  const source = join(root, "hello");
  for (const file of ["manifest.ts", "src/declarations.ts", "src/main.ts"]) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), local(block(file)));
  }
  let host: ProcessPluginHost | undefined;
  let packed: string | undefined;
  try {
    // The guide's own commands, in its order: `npm init`'s package.json, `npm pkg set`, the build
    // (esbuild's API with the same settings) and the manifest script; then the packing `install .` does.
    writeFileSync(
      join(source, "package.json"),
      '{"name":"hello","version":"1.0.0","type":"module"}',
    );
    const command = (start: string): string =>
      block("install.sh")
        .split("\n")
        .find((line) => line.startsWith(start)) ?? "";
    execFileSync("sh", ["-c", command("npm pkg set")], { cwd: source });
    expect(command("npx esbuild")).toContain("--outfile=dist/main.js");
    buildSync({
      entryPoints: [join(source, "src/main.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: join(source, "dist/main.js"),
    });
    execFileSync(process.execPath, command("node ").split(" ").slice(1), { cwd: source });
    const { archive: artifactPath, manifest } = packFolder(source);
    packed = artifactPath;
    stageLocalArtifact({
      artifactPath,
      stagingDirectory: join(root, "staged"),
      review: {
        sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
        manifest,
      },
    });

    const { declarations } = (await import(
      /* @vite-ignore */ pathToFileURL(join(source, "src/declarations.ts")).href
    )) as { declarations: readonly ContributionDescriptor[] };
    const mode: ContributionMode = {
      protocol: { major: 1, minor: 1 },
      features: ["contribution.registry.v1", "contribution.portable.v1"],
      interactions: ["group", "text"],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    };
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const instance = {
      runtimeId: "runtime",
      instanceId: "instance",
      profileId: "profile",
      configRevision: "config",
      generation: "generation",
      stateNamespace: "state",
      package: {
        origin: manifest.identity.origin,
        id: manifest.identity.id,
        digest: "digest",
        version: { major: 0, minor: 1, patch: 0 },
      },
    };
    const handler = { id: "hello", inputContract: "json-v1", outputContract: "json-v1" };
    const generations = new PluginGenerationRegistry();
    const registry = new ContributionRegistry(instance.package.id, mode);
    const dispatcher = new PluginCommandDispatcher(registry, generations);
    const presentation = new PluginPresentationBackend(registry, mode, () => true);
    const ledger = new PluginEffectLedger(
      { current: () => ({ epoch: 0, allowed: true }) },
      { "presentation.publish": presentation },
      () => 0,
      mode,
    );
    const scope = {
      ...identity,
      profileId: "profile",
      configRevision: "config",
      generation: "generation",
      operationId: "operation",
      runId: "run",
    };
    const occurrence = (deadline: number) => ({
      instance,
      identity,
      operationId: "operation",
      runId: "run",
      deadline,
      purpose: "invocation" as const,
      admittedConfig: {},
      permissionMode: "declared" as const,
      permissionCeiling: ["presentation.publish" as const],
      requestedCapabilities: ["presentation.publish" as const],
      registryLease: "fixture",
    });
    await activatePluginFixture(root, instance, declarations, [handler], generations);
    scope.generation = instance.generation;
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [join(source, "dist/main.js")],
      cwd: source,
      env: {
        SYPI_PLUGIN_PACKAGE: JSON.stringify(instance.package),
        SYPI_PLUGIN_REGISTRY_REVISION: registry.revision,
      },
      stateRoot: root,
      instance,
      ledger: new PluginHostReservationModel(),
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators: { input: () => true, output: () => true } }],
      effects: ledger,
      events: new PluginEventPublisher(),
      generations,
      contributionMode: mode,
      contributions: {
        registry,
        reviewed: declarations,
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (_scope, deadline) => occurrence(deadline),
      captureObservation: (_params, deadline) => occurrence(deadline),
    });
    dispatcher.bind({ host, instance, eligible: () => true });
    await host.ready;
    expect(await host.invoke("call", scope, handler, "")).toMatchObject({
      status: "completed",
      output: { status: "ok" },
    });
    expect(JSON.stringify(presentation.snapshot())).toContain("Hello from your plugin.");
  } finally {
    await host?.shutdown("failed");
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
    if (packed) rmSync(dirname(packed), { recursive: true, force: true });
  }
});
