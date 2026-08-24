import { runCommand } from "./release-candidate-pack-support.mjs";
import { redactChildFailure } from "./release-candidate-pack-process-environment.mjs";

export function runConsumerCommand(command, args, options, environment) {
  try {
    return runCommand(command, args, options);
  } catch (error) {
    throw new Error(redactChildFailure(error, environment), { cause: error });
  }
}
