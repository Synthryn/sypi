import { npmCommand } from "./release-candidate-pack-support.mjs";
import { createChildEnvironment } from "./release-candidate-pack-process-environment.mjs";
import { runConsumerCommand } from "./release-candidate-pack-process-command.mjs";

export function installConsumer(consumer, environment, registryUrl) {
  runConsumerCommand(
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
      env: createChildEnvironment({ ...environment, npm_config_offline: "false" }),
      label: "installing release candidate consumer",
    },
    environment,
  );
}
