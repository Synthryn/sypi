/**
 * Bash Spawn Hook Example
 *
 * Adjusts command, cwd, and env before execution.
 *
 * Usage:
 *   sypi -e ./bash-spawn-hook.ts
 */

import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { createBashTool } from "@synthryn/sypi-coding-agent";

export default function (api: ExtensionAPI) {
  const cwd = process.cwd();

  const bashTool = createBashTool(cwd, {
    spawnHook: ({ command, cwd: spawnCwd, env }) => ({
      command: `source ~/.profile\n${command}`,
      cwd: spawnCwd,
      env: { ...env, SYPI_SPAWN_HOOK: "1" },
    }),
  });

  api.registerTool({
    ...bashTool,
    execute: async (id, params, signal, onUpdate, _ctx) => {
      return bashTool.execute(id, params, signal, onUpdate);
    },
  });
}
