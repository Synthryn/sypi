// SyPi deliberately stores its journal in node:sqlite. Node announces that module as
// experimental on stderr, which lands in the user's terminal after the TUI exits. Call this
// at each SyPi process or worker entry before the first warning tick: it replaces only
// Node's default printer, drops that single notice and forwards every other warning
// unchanged. With --no-warnings there is no default printer, so nothing is installed.
export function silenceSqliteExperimentalWarning(): void {
  const [printWarning] = process.listeners("warning");
  if (!printWarning) return;
  process.off("warning", printWarning);
  process.on("warning", (warning) => {
    if (
      warning.name === "ExperimentalWarning" &&
      warning.message.startsWith("SQLite is an experimental feature")
    )
      return;
    printWarning(warning);
  });
}
