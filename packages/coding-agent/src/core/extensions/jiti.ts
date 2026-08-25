import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti/static";
import { getAgentDir, isBunBinary } from "../../config.ts";
import { BUNDLED_EXTENSION_MODULES } from "./bundled-modules.ts";

const require = createRequire(import.meta.url);
const STATE_DIR_NAME = "sypi";

/** Get aliases for jiti in Node.js/development mode. */
let aliasesCache: Record<string, string> | null = null;

function getAliases(): Record<string, string> {
  if (aliasesCache) return aliasesCache;

  const dir = path.dirname(fileURLToPath(import.meta.url));
  const packageIndex = path.resolve(dir, "../..", "index.js");
  const extensionApiEntry = path.resolve(dir, "../..", "extension-api.js");
  const sessionUsageEntry = path.resolve(dir, "..", "session-usage.js");
  const discoveryEntry = path.resolve(dir, "..", "discovery", "external.js");

  const typeboxEntry = require.resolve("typebox");
  const typeboxCompileEntry = require.resolve("typebox/compile");
  const typeboxValueEntry = require.resolve("typebox/value");

  const piCodingAgentEntry = packageIndex;
  const piAgentCoreEntry = fileURLToPath(import.meta.resolve("@synthryn/sypi-agent-core"));
  const piTuiEntry = fileURLToPath(import.meta.resolve("@synthryn/sypi-tui"));
  // Extensions resolve the SyPi AI root to the compat entrypoint (a strict
  // superset of the core entrypoint): existing extensions using the old
  // global API keep working at runtime until compat is removed.
  const piAiCompatEntry = fileURLToPath(import.meta.resolve("@synthryn/sypi-ai/compat"));
  const piAiGoogleSharedEntry = fileURLToPath(
    import.meta.resolve("@synthryn/sypi-ai/api/google-shared"),
  );
  const piAiOauthEntry = fileURLToPath(import.meta.resolve("@synthryn/sypi-ai/oauth"));
  const piAiProvidersEntry = fileURLToPath(import.meta.resolve("@synthryn/sypi-ai/providers/all"));

  aliasesCache = {
    "@synthryn/sypi-coding-agent": piCodingAgentEntry,
    "@synthryn/sypi-coding-agent/extension-api": extensionApiEntry,
    "@synthryn/sypi-coding-agent/extension-report": path.resolve(
      dir,
      "../..",
      "extension-report.js",
    ),
    "@synthryn/sypi-coding-agent/extension-ui": path.resolve(dir, "../..", "extension-ui.js"),
    "@synthryn/sypi-coding-agent/session-usage": sessionUsageEntry,
    "@synthryn/sypi-coding-agent/discovery": discoveryEntry,
    "@synthryn/sypi-agent-core": piAgentCoreEntry,
    "@synthryn/sypi-tui": piTuiEntry,
    "@synthryn/sypi-ai/api/google-shared": piAiGoogleSharedEntry,
    "@synthryn/sypi-ai/providers/all": piAiProvidersEntry,
    "@synthryn/sypi-ai/compat": piAiCompatEntry,
    "@synthryn/sypi-ai/oauth": piAiOauthEntry,
    "@synthryn/sypi-ai": piAiCompatEntry,
    typebox: typeboxEntry,
    "typebox/compile": typeboxCompileEntry,
    "typebox/value": typeboxValueEntry,
    "@sinclair/typebox": typeboxEntry,
    "@sinclair/typebox/compile": typeboxCompileEntry,
    "@sinclair/typebox/value": typeboxValueEntry,
  };

  return aliasesCache;
}

/** Create one pass-scoped jiti instance for extension loading. */
export function createExtensionJiti(): ReturnType<typeof createJiti> {
  return createJiti(import.meta.url, {
    moduleCache: false,
    // jiti's default transpile cache is the OS temp directory, which macOS
    // reaps: the next start after a reap re-transpiles every extension and
    // costs seconds. Keeping it in this product's own state subtree makes a
    // cold start something the user causes, not something the OS schedules.
    fsCache: path.join(getAgentDir(), STATE_DIR_NAME, "cache", "transpile"),
    // In Bun binary: use virtualModules for bundled packages (no filesystem resolution)
    // Also disable tryNative so jiti handles ALL imports (not just the entry point)
    // In Node.js/dev: use aliases to resolve to node_modules paths
    ...(isBunBinary
      ? { virtualModules: BUNDLED_EXTENSION_MODULES, tryNative: false }
      : { alias: getAliases() }),
  });
}

/** Create one pass-scoped importer for restricted package declaration loaders. */
export function createExtensionModuleImporter(): (specifier: string) => Promise<unknown> {
  const jiti = createExtensionJiti();
  return (specifier) => jiti.import(specifier);
}
