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
      {/* A row and columns apart: stacked tracks would run into one bar. */}
      <div className="flex flex-row flex-wrap gap-x-col-4 gap-y-row-1">
        {TOOL_NAMES.map((tool) => (
          <div key={tool} className="flex flex-row w-[22ch]">
            <Switch
              testId={`grants-tool-${tool}`}
              label={tool}
              checked={on.includes(tool)}
              onChange={() => tools.toggle(tool)}
            />
          </div>
        ))}
      </div>
      {refused === "last" && <Notice tone="warning">{labels.toolsLast}</Notice>}
      {refused === "unsaved" && <Notice tone="danger">{labels.toolsUnsaved}</Notice>}
      {restart && <Notice tone="warning">{labels.toolsRestart}</Notice>}
    </Card>
  );
}
