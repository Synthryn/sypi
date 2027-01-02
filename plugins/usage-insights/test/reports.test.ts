import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { observedPlugin } from "../../../tests/helpers/plugin-observer-process.ts";
import { Store } from "../src/store.ts";

it("loses one event while another process holds the ledger, and counts the ones after it", async () => {
  const data = realpathSync(mkdtempSync(join(tmpdir(), "sypi-insights-")));
  const plugin = await observedPlugin({
    main: join(resolve(import.meta.dirname, ".."), "dist/main.js"),
    pluginId: "usage-insights",
    env: { SYPI_PLUGIN_DATA_DIR: data, SYPI_PLUGIN_WORKSPACE: "/workspace" },
    answer: () => ({}),
  });
  const compact = async () => {
    plugin.publish({ phase: "compaction.waiting", outcome: "pending" });
    await plugin.settled();
  };
  try {
    await compact();
    const holder = new DatabaseSync(join(data, "insights.json.lock"));
    holder.exec("BEGIN IMMEDIATE");
    await compact();
    holder.close();
    await compact();
    const days = Object.values(new Store(data).days);
    expect(days.map((day) => day["workspace"]?.compactions)).toEqual([2]);
  } finally {
    await plugin.stop();
    rmSync(data, { recursive: true, force: true });
  }
});
