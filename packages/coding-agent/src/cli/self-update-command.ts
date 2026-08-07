import chalk from "chalk";
import { allSelfUpdateCommands, detectInstallChannel, runSelfUpdate } from "../core/self-update.ts";

/** Run the `update` self-update flow: detect the install channel and upgrade through it. */
export async function handleSelfUpdateCommand(): Promise<boolean> {
  const channel = await detectInstallChannel();
  if (channel === "unknown") {
    process.stderr.write(
      `${chalk.yellow("cannot determine how sypi was installed; run one of these to update:")}\n`,
    );
    for (const command of allSelfUpdateCommands()) {
      process.stdout.write(`  ${command}\n`);
    }
    process.exitCode = 1;
    return true;
  }
  const result = await runSelfUpdate(channel);
  if (result.ok) {
    process.stdout.write(
      `${chalk.green(`updated sypi via ${channel}; restart sypi to use the new version`)}\n`,
    );
  } else {
    process.stderr.write(
      `${chalk.red(`update via ${channel} failed (exit ${result.code}); install a new release manually`)}\n`,
    );
    process.exitCode = 1;
  }
  return true;
}
