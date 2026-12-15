import type { ReactElement } from "react";
import { TOOL_NAMES } from "../../config/domains/prompt-knobs.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge, Button, Card, Notice, Row, SectionHeader } from "../../ui/index.ts";
import type { ToolSwitches } from "./tool-switches.ts";

/** Every tool the agent can be offered, each with an on/off switch. */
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
          <Row key={tool} wrap gap={1}>
            <span className="text-ink break-words flex-1 min-w-0">
              {fill(offered ? labels.toolOnLine : labels.toolOffLine, { tool })}
            </span>
            <Badge tone={offered ? "success" : "muted"}>{offered ? "on" : "off"}</Badge>
            <Button
              testId={`grants-tool-${tool}`}
              size="compact"
              variant="secondary"
              label={fill(offered ? labels.toolWithdraw : labels.toolOffer, { tool })}
              onPress={() => tools.toggle(tool)}
            />
          </Row>
        );
      })}
      {refused === "last" && <Notice tone="warning">{labels.toolsLast}</Notice>}
      {refused === "unsaved" && <Notice tone="danger">{labels.toolsUnsaved}</Notice>}
      {restart && <Notice tone="warning">{labels.toolsRestart}</Notice>}
    </Card>
  );
}
