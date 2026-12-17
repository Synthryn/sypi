import { CliFrame } from "../../composer/cli.tsx";
import { CliStatusLine } from "../../statusline/cli.tsx";
import { StagedStatusLine } from "./visual-previews.tsx";
import { Conversation, Field } from "./preview-sample.tsx";
import { CardFrame } from "./preview-frame.tsx";
import { ZEN_KIT } from "./preview-zen.tsx";
import type { PreviewKit } from "./preview-kit.tsx";

/**
 * The Minimal (plain scrolling CLI) preview pieces: its prompt row, its status row and the same
 * one-line tool calls; it sits in Full's card; the full-only layout note is Zen's.
 */
export const MINIMAL_KIT: PreviewKit = {
  ...ZEN_KIT,
  frame: CardFrame,
  status: (ctx) => <StagedStatusLine ctx={ctx} bar={CliStatusLine} />,
  composer: (ctx) => (
    <CliFrame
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
};
