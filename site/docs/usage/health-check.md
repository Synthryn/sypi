# Health Check

`/doctor` is a read-only health check that surfaces the failures that
otherwise stay silent on a given machine: provider auth and OAuth expiry,
background-LLM reachability, the rtk proxy's missing-binary degradation, MCP
server reachability, profile/state parse health, active-profile config
validation (bad values, unknown keys, dangling references), filesystem
sandbox coverage (platform, tool scope, operation scope, enforce vs
report-only — see [Security](../reference/security.md)), the verification
gate, and scratch-directory growth.

It never mutates, never makes an LLM call, and costs zero standing tokens —
run it as often as you like. Extensions also self-report problems live
through the session UI (`ctx.ui.notify`) as they happen, so `/doctor` is for
the things that fail _silently_ rather than the things that already surface
on their own.
