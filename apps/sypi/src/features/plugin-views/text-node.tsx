import { LongCode } from "../../ui/long-text-view.tsx";
import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { PluginDetails } from "../tool-cards/plugin-body.tsx";
import { pluginText } from "../tool-cards/plugin-text.ts";
import { Line } from "./grid.tsx";
import { blocksOf } from "./text.ts";

/** A package's text, a line at a time, in plain words with its bookkeeping behind a button. */
export function TextNode({ text }: { readonly text: string }): ReactElement {
  return (
    <div className="flex flex-col">
      {blocksOf(text).map((block, at) =>
        block.code ? (
          <LongCode
            key={at}
            code={block.text}
            language={block.language}
            lineNumbers={block.firstLine !== undefined}
            firstLineNumber={block.firstLine ?? 1}
          />
        ) : (
          <Words key={at} text={block.text} />
        ),
      )}
    </div>
  );
}

function Words({ text }: { readonly text: string }): ReactElement {
  const { config } = useEnvironment();
  const words = pluginText(text, config.tools);
  return (
    <div className="flex flex-col">
      {words.text.split("\n").map((line, at) => (
        <Line key={at} text={line} />
      ))}
      <PluginDetails details={words.details} />
    </div>
  );
}
