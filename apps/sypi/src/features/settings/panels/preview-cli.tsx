import { CliFrame } from "../../composer/cli.tsx";
import { CliStatusLine } from "../../statusline/cli.tsx";
import { Conversation, Field } from "./preview-sample.tsx";
import { ZEN_KIT } from "./preview-zen.tsx";
import type { PreviewKit } from "./preview-kit.tsx";

/**
 * The Minimal (plain scrolling CLI) preview pieces: its prompt row, its status row and the same
 * one-line tool calls; the label-over-rule frame and the full-only layout note are Zen's.
 */
export const MINIMAL_KIT: PreviewKit = {
  ...ZEN_KIT,
  status: (ctx) => <CliStatusLine app={ctx.app} client={ctx.client} />,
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
