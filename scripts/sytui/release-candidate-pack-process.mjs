import { canonicalJson, digestText } from "./release-candidate-pack-support.mjs";
import { createChildEnvironment } from "./release-candidate-pack-process-environment.mjs";
import { runConsumerCommand } from "./release-candidate-pack-process-command.mjs";

export { installConsumer } from "./release-candidate-pack-install.mjs";
export {
  createChildEnvironment,
  redactChildFailure,
} from "./release-candidate-pack-process-environment.mjs";

export function runConsumer(consumer, environment, artifact) {
  const output = runConsumerCommand(
    process.execPath,
    ["verify.mjs"],
    {
      cwd: consumer,
      env: createChildEnvironment(environment),
      label: "running release candidate consumer",
    },
    environment,
  );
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
