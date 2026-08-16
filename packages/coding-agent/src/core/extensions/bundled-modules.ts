// Static imports keep extension-visible packages inside compiled Bun binaries.
import * as _bundledMcpClient from "@modelcontextprotocol/sdk/client/index.js";
import * as _bundledMcpStdio from "@modelcontextprotocol/sdk/client/stdio.js";
import * as _bundledMcpHttp from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as _bundledMcpTypes from "@modelcontextprotocol/sdk/types.js";
import * as _bundledPiAgentCore from "@synthryn/sypi-agent-core";
import * as _bundledPiAiGoogleShared from "@synthryn/sypi-ai/api/google-shared";
import * as _bundledPiAiCompat from "@synthryn/sypi-ai/compat";
import * as _bundledPiAiOauth from "@synthryn/sypi-ai/oauth";
import * as _bundledPiAiProviders from "@synthryn/sypi-ai/providers/all";
import * as _bundledPiTui from "@synthryn/sypi-tui";
import * as _bundledPiCodingAgent from "../../index.ts";
import * as _bundledExtensionApi from "../../extension-api.ts";
import * as _bundledExtensionReport from "../../extension-report.ts";
import * as _bundledExtensionUi from "../../extension-ui.ts";
import * as _bundledSessionUsage from "../session-usage.ts";
import * as _bundledDiscoveryRegistry from "../discovery/external.ts";
import * as _bundledTypebox from "typebox";
import * as _bundledTypeboxCompile from "typebox/compile";
import * as _bundledTypeboxValue from "typebox/value";
import * as _bundledUnpdf from "unpdf";

/** Modules available to extensions through jiti's compiled-binary map. */
export const BUNDLED_EXTENSION_MODULES: Record<string, unknown> = {
  typebox: _bundledTypebox,
  "typebox/compile": _bundledTypeboxCompile,
  "typebox/value": _bundledTypeboxValue,
  "@sinclair/typebox": _bundledTypebox,
  "@sinclair/typebox/compile": _bundledTypeboxCompile,
  "@sinclair/typebox/value": _bundledTypeboxValue,
  "@synthryn/sypi-agent-core": _bundledPiAgentCore,
  "@synthryn/sypi-tui": _bundledPiTui,
  // Extensions resolve the SyPi AI root to the compat entrypoint (a strict
  // superset of the core entrypoint): existing extensions using the old
  // global API keep working at runtime until compat is removed.
  "@synthryn/sypi-ai": _bundledPiAiCompat,
  "@synthryn/sypi-ai/api/google-shared": _bundledPiAiGoogleShared,
  "@synthryn/sypi-ai/compat": _bundledPiAiCompat,
  "@synthryn/sypi-ai/oauth": _bundledPiAiOauth,
  "@synthryn/sypi-ai/providers/all": _bundledPiAiProviders,
  "@synthryn/sypi-coding-agent": _bundledPiCodingAgent,
  "@synthryn/sypi-coding-agent/extension-api": _bundledExtensionApi,
  "@synthryn/sypi-coding-agent/extension-report": _bundledExtensionReport,
  "@synthryn/sypi-coding-agent/extension-ui": _bundledExtensionUi,
  "@synthryn/sypi-coding-agent/session-usage": _bundledSessionUsage,
  "@synthryn/sypi-coding-agent/discovery": _bundledDiscoveryRegistry,
  unpdf: _bundledUnpdf,
  "@modelcontextprotocol/sdk/client/index.js": _bundledMcpClient,
  "@modelcontextprotocol/sdk/client/stdio.js": _bundledMcpStdio,
  "@modelcontextprotocol/sdk/client/streamableHttp.js": _bundledMcpHttp,
  "@modelcontextprotocol/sdk/types.js": _bundledMcpTypes,
};
