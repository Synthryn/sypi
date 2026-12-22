// Node's experimental node:sqlite notice would land in the user's terminal after the TUI exits.
// Drop only that one; call at each process or worker entry before the first warning tick.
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
