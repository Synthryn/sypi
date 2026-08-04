/**
 * sypi-core/stale — narrow detection of SyPi's stale-context guard. Absorbed
 * into @synthryn/sypi-coding-agent; this root module is a re-export shim so
 * legacy `../../core/*` imports keep resolving.
 */
export { isStaleContextError } from "@synthryn/sypi-coding-agent";
