import type { ReactElement, ReactNode } from "react";
import { ZenFrame } from "../../composer/zen.tsx";
import { ZenStatusLine } from "../../statusline/zen.tsx";
import { useEnvironment } from "../../../theme/context.tsx";
import { Divider } from "../../../ui/card.tsx";
import { Conversation, Field } from "./preview-sample.tsx";
import type { PreviewKit } from "./preview-kit.tsx";

/** A quiet label over a hairline rule, for an interface drawn straight onto the screen rather than in cards. */
function Ruled({
  part,
  title,
  children,
}: {
  readonly part: string;
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const rule = config.appearance.ascii ? "-" : "\u2500";
  return (
    <div data-testid={`settings-preview-${part}`} className="flex flex-col">
      <span
        className={`${theme.typography.chrome} overflow-hidden whitespace-nowrap text-subtle`}
      >{`${rule} ${title} ${rule.repeat(240)}`}</span>
      {children}
      <Divider />
    </div>
  );
}

function FullOnly(): ReactElement {
  const { theme, config } = useEnvironment();
  return (
    <span className={`${theme.typography.chrome} text-subtle`}>
      {config.editors.layoutFullOnly}
    </span>
  );
}

/** The Zen interface's preview pieces: its one-row status line, filled prompt and one-line tool calls. */
export const ZEN_KIT: PreviewKit = {
  status: (ctx) => <ZenStatusLine app={ctx.app} client={ctx.client} />,
  composer: (ctx) => (
    <ZenFrame
      list={null}
      app={ctx.app}
      field={<Field />}
      pastes={[]}
      notice={undefined}
      running={false}
      onSend={() => undefined}
      onStop={() => undefined}
    />
  ),
  tools: () => <Conversation />,
  layout: () => <FullOnly />,
  frame: ({ part, title, children }) => (
    <Ruled part={part} title={title}>
      {children}
    </Ruled>
  ),
};
