/** Packages released together under the product version. */
export interface PublishedPackage {
  readonly path: string;
  readonly name: string;
}

/** Publish order follows exact internal dependency edges. */
export const PUBLISHED_PACKAGES: readonly PublishedPackage[] = [
  { path: "packages/tui", name: "@synthryn/sypi-tui" },
  { path: "packages/ai", name: "@synthryn/sypi-ai" },
  { path: "packages/agent", name: "@synthryn/sypi-agent-core" },
  { path: "packages/storage/sqlite-node", name: "@synthryn/sypi-storage-sqlite-node" },
  { path: "packages/coding-agent", name: "@synthryn/sypi-coding-agent" },
  { path: "packages/extensions/sypi-ast-edit", name: "@synthryn/sypi-ast-edit" },
  { path: "packages/extensions/sypi-budget", name: "@synthryn/sypi-budget" },
  { path: "packages/extensions/sypi-checkpoint", name: "@synthryn/sypi-checkpoint" },
  { path: "packages/extensions/sypi-code-intel", name: "@synthryn/sypi-code-intel" },
  { path: "packages/extensions/sypi-codegraph", name: "@synthryn/sypi-codegraph" },
  { path: "packages/extensions/sypi-compaction", name: "@synthryn/sypi-compaction" },
  { path: "packages/extensions/sypi-context", name: "@synthryn/sypi-context" },
  { path: "packages/extensions/sypi-digest", name: "@synthryn/sypi-digest" },
  { path: "packages/extensions/sypi-drift", name: "@synthryn/sypi-drift" },
  { path: "packages/extensions/sypi-goal", name: "@synthryn/sypi-goal" },
  { path: "packages/extensions/sypi-hashline", name: "@synthryn/sypi-hashline" },
  { path: "packages/extensions/sypi-loopguard", name: "@synthryn/sypi-loopguard" },
  { path: "packages/extensions/sypi-minimax-provider", name: "@synthryn/sypi-minimax-provider" },
  { path: "packages/extensions/sypi-netpeek", name: "@synthryn/sypi-netpeek" },
  { path: "packages/extensions/sypi-notify", name: "@synthryn/sypi-notify" },
  { path: "packages/extensions/sypi-openrouter", name: "@synthryn/sypi-openrouter" },
  { path: "packages/extensions/sypi-osc", name: "@synthryn/sypi-osc" },
  { path: "packages/extensions/sypi-playbook", name: "@synthryn/sypi-playbook" },
  { path: "packages/extensions/sypi-tasks", name: "@synthryn/sypi-tasks" },
  { path: "packages/extensions/sypi-plumber", name: "@synthryn/sypi-plumber" },
  { path: "packages/extensions/sypi-plan", name: "@synthryn/sypi-plan" },
  { path: "packages/extensions/sypi-redact", name: "@synthryn/sypi-redact" },
  { path: "packages/extensions/sypi-scratch", name: "@synthryn/sypi-scratch" },
  { path: "packages/extensions/sypi-scope", name: "@synthryn/sypi-scope" },
  { path: "packages/extensions/sypi-slashguard", name: "@synthryn/sypi-slashguard" },
  { path: "packages/extensions/sypi-slop", name: "@synthryn/sypi-slop" },
  { path: "packages/extensions/sypi-survey", name: "@synthryn/sypi-survey" },
  { path: "packages/extensions/sypi-swagger", name: "@synthryn/sypi-swagger" },
  { path: "packages/extensions/sypi-stdin", name: "@synthryn/sypi-stdin" },
  { path: "packages/extensions/sypi-telemetry", name: "@synthryn/sypi-telemetry" },
  { path: "packages/extensions/sypi-verify", name: "@synthryn/sypi-verify" },
  { path: "packages/extensions/sypi-tracker", name: "@synthryn/sypi-tracker" },
  { path: "packages/extensions/sypi-view", name: "@synthryn/sypi-view" },
  { path: "packages/server", name: "@synthryn/sypi-server" },
  { path: "packages/theme-pack-ember", name: "@synthryn/sypi-theme-pack-ember" },
];
