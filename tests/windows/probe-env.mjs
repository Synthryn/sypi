import { listProcesses } from "../../packages/runtime/src/plugins/process-resources.ts";

for (let i = 0; i < 4; i++) {
  const at = performance.now();
  const text = await listProcesses(process.platform).catch(
    (error) => `FAILED ${error.stderr ?? error}`,
  );
  const rows = text.trim().split("\n");
  const own = rows.find((row) => row.trim().startsWith(`${process.pid} `));
  process.stdout.write(
    `RESULT ${Math.round(performance.now() - at)} ms rows=${rows.length} own=${own} parent=${process.ppid} first=${rows[0].slice(0, 300)}\n`,
  );
}
