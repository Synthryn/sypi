import type { ReactElement } from "react";
import { TOOL_NAMES } from "../../config/domains/prompt-knobs.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Switch } from "../../ui/fields.tsx";
import { Card, Notice, SectionHeader } from "../../ui/index.ts";
import type { ToolSwitches } from "./tool-switches.ts";

export function ToolsCard({ tools }: { readonly tools: ToolSwitches }): ReactElement {
  const { config } = useEnvironment();
  const labels = config.grants;
  const { on, restart, refused } = useStore(tools.state, (s) => s);
  return (
    <Card compact>
      <SectionHeader title={labels.toolsTitle} />
      <span className="text-subtle break-words">{labels.toolsIntro}</span>
      {TOOL_NAMES.map((tool) => {
        const offered = on.includes(tool);
        return (
          <Switch
            key={tool}
            testId={`grants-tool-${tool}`}
            label={tool}
            checked={offered}
            onChange={() => tools.toggle(tool)}
          />
        );
      })}
      {refused === "last" && <Notice tone="warning">{labels.toolsLast}</Notice>}
      {refused === "unsaved" && <Notice tone="danger">{labels.toolsUnsaved}</Notice>}
      {restart && <Notice tone="warning">{labels.toolsRestart}</Notice>}
    </Card>
  );
}
