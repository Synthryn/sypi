import type { ReactElement } from "react";
import { isHidden, type McpServerView } from "../../runtime/mcp.ts";
import { graphemes } from "../../text/graphemes.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Field, Heading, Row } from "../extensions/kit.tsx";
import type { Mcp, McpForm } from "./model.ts";

/** The extra headers a remote server receives: names shown, values only ever as masks. */
export function Headers({
  mcp,
  form,
  stored,
}: {
  readonly mcp: Mcp;
  readonly form: McpForm;
  readonly stored: readonly string[];
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcp;
  return (
    <div className="flex flex-col">
      <Heading>{labels.headersHeading}</Heading>
      {form.headers.map((entry) => (
        <Row key={entry.name}>
          <span className="text-ink">{entry.name}</span>
          <span className="text-subtle">
            {entry.value !== undefined
              ? labels.maskGlyph.repeat(graphemes(entry.value).length)
              : stored.includes(entry.name)
                ? labels.headerSet
                : labels.headerUnset}
          </span>
          <Btn label={labels.headerRemoveLabel} onClick={() => mcp.removeHeader(entry.name)} />
        </Row>
      ))}
      <Row>
        <Field
          placeholder={labels.headerNamePlaceholder}
          value={form.headerName}
          onChange={(headerName) => mcp.patchForm({ headerName })}
        />
        <Field
          placeholder={labels.headerValuePlaceholder}
          value={labels.maskGlyph.repeat(graphemes(form.headerValue).length)}
          onChange={mcp.editHeaderValue}
        />
        <Btn label={labels.headerAddLabel} onClick={mcp.addHeader} />
      </Row>
    </div>
  );
}

/** The per-server timeout and the choice of which tools the model may use. */
export function Limits({
  mcp,
  form,
  tools,
}: {
  readonly mcp: Mcp;
  readonly form: McpForm;
  readonly tools: readonly string[];
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcp;
  return (
    <>
      <Heading>{labels.timeoutHeading}</Heading>
      <Field
        placeholder={fill(labels.timeoutPlaceholder, { seconds: config.mcp.connectTimeoutSeconds })}
        value={form.timeout}
        onChange={(timeout) => mcp.patchForm({ timeout })}
      />
      <div className="flex flex-col">
        <Heading>{labels.toolChoiceHeading}</Heading>
        {tools.length === 0 ? (
          <span className="text-subtle">{labels.toolChoiceHint}</span>
        ) : (
          <Row>
            {tools.map((name) => (
              <Btn
                key={name}
                accent={!isHidden(form.toolFilter, name)}
                testId={`mcp-tool-${name}`}
                label={fill(
                  isHidden(form.toolFilter, name) ? labels.toolHidden : labels.toolShown,
                  {
                    name,
                  },
                )}
                onClick={() => mcp.toggleTool(name)}
              />
            ))}
          </Row>
        )}
      </div>
    </>
  );
}

/** What a saved server adds to its card: header names with set state, its timeout, hidden tools. */
export function Extras({ server }: { readonly server: McpServerView }): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const names = server.transport.kind === "remote" ? (server.transport.headers ?? []) : [];
  return (
    <>
      {names.length > 0 && (
        <span className="text-subtle break-words">
          {fill(labels.headersSummary, {
            names: names
              .map(
                (name) =>
                  `${name} (${server.headersSet?.includes(name) ? labels.headerSet : labels.headerUnset})`,
              )
              .join(", "),
          })}
        </span>
      )}
      {server.timeoutSeconds !== undefined && (
        <span className="text-subtle">
          {fill(labels.timeoutSummary, { seconds: server.timeoutSeconds })}
        </span>
      )}
      {(server.hiddenTools ?? []).length > 0 && (
        <span className="text-subtle break-words">
          {fill(labels.hiddenToolsText, { names: (server.hiddenTools ?? []).join(", ") })}
        </span>
      )}
    </>
  );
}
