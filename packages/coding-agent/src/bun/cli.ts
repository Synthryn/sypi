#!/usr/bin/env node
import { registerBunOAuthFlows } from "@synthryn/sypi-ai/bun-oauth";
import { APP_NAME } from "../config.ts";
import { restoreSandboxEnv } from "./restore-sandbox-env.ts";

process.title = APP_NAME;
process.emitWarning = (() => {}) as typeof process.emitWarning;

registerBunOAuthFlows();

restoreSandboxEnv();

await import("./register-bedrock.ts");
await import("../cli.ts");
