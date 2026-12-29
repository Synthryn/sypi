// The client tests that run on Windows without a SyTUI binary, with the client suite's own setup.
import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";
import client from "./apps/sypi/vitest.config.ts";
import { CLIENT_WITHOUT_SYTUI } from "./tests/windows/client.ts";
import { useLongTemp } from "./tests/windows/long-temp.ts";

const gone = CLIENT_WITHOUT_SYTUI.filter((file) => !existsSync(file));
if (CLIENT_WITHOUT_SYTUI.length === 0 || gone.length > 0) {
  throw new Error(`no tests to run for: ${gone.join(", ") || "the client"}`);
}
useLongTemp();

// Not mergeConfig: it would add these files to the client's whole selection.
export default defineConfig({ ...client, test: { ...client.test, include: CLIENT_WITHOUT_SYTUI } });
