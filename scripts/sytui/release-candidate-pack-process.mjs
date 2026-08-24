import {
  canonicalJson,
  digestText,
  npmCommand,
  runCommand,
} from "./release-candidate-pack-support.mjs";

export function installConsumer(consumer, environment, registryUrl) {
  runCommand(
    npmCommand(),
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      `--registry=${registryUrl}`,
      "--loglevel=error",
    ],
    {
      cwd: consumer,
      env: { ...environment, npm_config_offline: "false" },
      label: "installing release candidate consumer",
    },
  );
}

export function runConsumer(consumer, environment, artifact) {
  const output = runCommand(process.execPath, ["verify.mjs"], {
    cwd: consumer,
    env: environment,
    label: "running release candidate consumer",
  });
  const line = output
    .split(/\r?\n/u)
    .find((candidate) => candidate.startsWith("sytui-release-consumer: "));
  if (line === undefined) throw new Error("release candidate consumer did not emit a receipt");
  let receipt;
  try {
    receipt = JSON.parse(line.slice("sytui-release-consumer: ".length));
  } catch (error) {
    throw new Error("release candidate consumer emitted malformed receipt", { cause: error });
  }
  if (receipt.artifactDigest !== digestText(canonicalJson(artifact))) {
    throw new Error("release candidate consumer receipt is stale for the artifact");
  }
  return receipt;
}
