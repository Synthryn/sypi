import type { ReactElement } from "react";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { isHidden, type McpServerView } from "../../runtime/mcp.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { maskText, type Mcp, type McpForm } from "./model.ts";
import { Button } from "../../ui/button.tsx";
import { SectionHeader } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";
import { Field } from "../../ui/fields.tsx";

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
      <SectionHeader title={labels.headersHeading} />
      {form.headers.map((entry) => (
        <Row key={entry.name} wrap>
          <span className="text-ink">{entry.name}</span>
          <span className="text-subtle">
            {entry.value !== undefined
              ? maskText(entry.value, labels.maskGlyph)
              : stored.includes(entry.name)
                ? labels.headerSet
                : labels.headerUnset}
          </span>
          <Button
            size="compact"
            label={labels.headerRemoveLabel}
            onPress={() => mcp.removeHeader(entry.name)}
          />
        </Row>
      ))}
      <Row wrap>
        <Field
          placeholder={labels.headerNamePlaceholder}
          value={form.headerName}
          onChange={(headerName) => mcp.patchForm({ headerName })}
        />
        <Field
          placeholder={labels.headerValuePlaceholder}
          value={maskText(form.headerValue, labels.maskGlyph)}
          onChange={mcp.editHeaderValue}
        />
        <Button size="compact" label={labels.headerAddLabel} onPress={mcp.addHeader} />
      </Row>
    </div>
  );
}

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
      <SectionHeader title={labels.timeoutHeading} />
      <Field
        placeholder={fill(labels.timeoutPlaceholder, { seconds: config.mcp.connectTimeoutSeconds })}
        value={form.timeout}
        onChange={(timeout) => mcp.patchForm({ timeout })}
      />
      <div className="flex flex-col">
        <SectionHeader title={labels.toolChoiceHeading} />
        {tools.length === 0 ? (
          <span className="text-subtle">{labels.toolChoiceHint}</span>
        ) : (
          <Row wrap>
            {tools.map((name) => (
              <Button
                size="compact"
                key={name}
                variant={!isHidden(form.toolFilter, name) ? "primary" : "secondary"}
                testId={`mcp-tool-${name}`}
                label={fill(
                  isHidden(form.toolFilter, name) ? labels.toolHidden : labels.toolShown,
                  {
                    name,
                  },
                )}
                onPress={() => mcp.toggleTool(name)}
              />
            ))}
          </Row>
        )}
      </div>
    </>
  );
}

/** What a server is given besides its command or address: the names of its variables or headers, never a value. */
export function Carried({ server }: { readonly server: McpServerView }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const { transport, envSet, headersSet = [] } = server;
  const stdio = transport.kind === "stdio";
  const names = (stdio ? transport.env : transport.headers) ?? [];
  if (names.length === 0) return null;
  const stored = stdio ? envSet : headersSet;
  const [set, unset] = stdio
    ? [labels.envKeep, labels.envEmpty]
    : [labels.headerSet, labels.headerUnset];
  return (
    <span className="text-subtle break-words">
      {fill(stdio ? labels.envSummary : labels.headersSummary, {
        names: names
          .map((name) => `${showForApproval(name)} (${stored.includes(name) ? set : unset})`)
          .join(", "),
      })}
    </span>
  );
}

export function Extras({ server }: { readonly server: McpServerView }): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcp;
  return (
    <>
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
