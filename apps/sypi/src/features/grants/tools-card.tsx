import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { TOOL_NAMES } from "../../config/domains/prompt-knobs.ts";
import { Btn, Card, Row } from "../extensions/kit.tsx";
import type { ToolSwitches } from "./tool-switches.ts";

/** Every tool the agent can be offered, each with an on/off switch. */
export function ToolsCard({ tools }: { readonly tools: ToolSwitches }): ReactElement {
  const { config } = useEnvironment();
  const labels = config.grants;
  const { on, restart, refused } = useStore(tools.state, (s) => s);
  return (
    <Card heading={labels.toolsTitle} spaced>
      <span className="text-subtle break-words">{labels.toolsIntro}</span>
      {TOOL_NAMES.map((tool) => {
        const offered = on.includes(tool);
        return (
          <Row key={tool}>
            <span className="text-ink break-words flex-1">
              {fill(offered ? labels.toolOnLine : labels.toolOffLine, { tool })}
            </span>
            <Btn
              testId={`grants-tool-${tool}`}
              label={fill(offered ? labels.toolWithdraw : labels.toolOffer, { tool })}
              onClick={() => tools.toggle(tool)}
            />
          </Row>
        );
      })}
      {refused === "last" && <span className="text-warning">{labels.toolsLast}</span>}
      {refused === "unsaved" && <span className="text-danger">{labels.toolsUnsaved}</span>}
      {restart && <span className="text-warning">{labels.toolsRestart}</span>}
    </Card>
  );
}
