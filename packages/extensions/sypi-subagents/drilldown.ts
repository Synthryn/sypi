/** Package-owned monitor surface retained under this path during runtime migration. */
export {
  createSubagentMonitor as createDrilldown,
  type SubagentMonitorComponent as DrilldownComponent,
  type SubagentMonitorDeps as DrilldownDeps,
  SUBAGENT_MONITOR_HINT as DRILL_HINT,
  SUBAGENT_MONITOR_READ_HINT as READ_HINT,
  subagentMonitorOutput as agentOutputText,
  renderSubagentMonitorDetail as renderAgentDetail,
} from "@synthryn/sypi-coding-agent/extension-api";
