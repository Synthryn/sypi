import type { ReactElement } from "react";
import { offeredTools, type McpServerView } from "../../runtime/mcp.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Card, Row, gapY } from "../../ui/index.ts";
import { Headers, Limits } from "./fields-view.tsx";
import { maskText, type Mcp, type McpForm } from "./model.ts";
import { Button } from "../../ui/button.tsx";
import { SectionHeader } from "../../ui/surfaces.tsx";
import { Field } from "../../ui/fields.tsx";

/** The variables a command server starts with: names shown, values only ever as masks. */
function Env({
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
      <SectionHeader title={labels.envHeading} />
      {form.env.map((entry) => (
        <Row key={entry.name} wrap gap={1}>
          <span className="text-ink">{entry.name}</span>
          <span className="text-subtle">
            {entry.value !== undefined
              ? maskText(entry.value, labels.maskGlyph)
              : stored.includes(entry.name)
                ? labels.envKeep
                : labels.envEmpty}
          </span>
          <Button
            size="compact"
            label={labels.envRemoveLabel}
            onPress={() => mcp.removeEnv(entry.name)}
          />
        </Row>
      ))}
      <Row wrap gap={1}>
        <Field
          placeholder={labels.envNamePlaceholder}
          value={form.envName}
          onChange={(envName) => mcp.patchForm({ envName })}
        />
        <Field
          placeholder={labels.envValuePlaceholder}
          value={maskText(form.envValue, labels.maskGlyph)}
          onChange={mcp.editEnvValue}
        />
        <Button size="compact" label={labels.envAddLabel} onPress={mcp.addEnv} />
      </Row>
    </div>
  );
}

/** Add/edit form for one MCP server, preserving masked env/header/token input and Tab order. */
export function McpServerForm({
  mcp,
  form,
  server,
}: {
  readonly mcp: Mcp;
  readonly form: McpForm;
  /** The server being edited, for its stored values and tools. */
  readonly server: McpServerView | undefined;
}): ReactElement {
  const stored = server?.envSet ?? [];
  const { config } = useEnvironment();
  const labels = config.mcp;
  return (
    <Card className={gapY(1)}>
      <Field
        autoFocus
        placeholder={labels.namePlaceholder}
        value={form.name}
        onChange={(name) => mcp.patchForm({ name })}
      />
      {form.mode === "new" && (
        <Field
          placeholder={labels.idPlaceholder}
          value={form.id}
          onChange={(id) => mcp.patchForm({ id })}
        />
      )}
      <Row wrap gap={1}>
        <Button
          size="compact"
          variant={form.kind === "stdio" ? "primary" : "secondary"}
          label={labels.stdioLabel}
          onPress={() => mcp.patchForm({ kind: "stdio" })}
        />
        <Button
          size="compact"
          variant={form.kind === "remote" ? "primary" : "secondary"}
          label={labels.remoteLabel}
          onPress={() => mcp.patchForm({ kind: "remote" })}
        />
      </Row>
      {form.kind === "stdio" ? (
        <>
          <Field
            placeholder={labels.commandPlaceholder}
            value={form.command}
            onChange={(command) => mcp.patchForm({ command })}
          />
          <Field
            placeholder={labels.argsPlaceholder}
            value={form.args}
            onChange={(args) => mcp.patchForm({ args })}
          />
          <Env mcp={mcp} form={form} stored={stored} />
        </>
      ) : (
        <>
          <Field
            placeholder={labels.urlPlaceholder}
            value={form.url}
            onChange={(url) => mcp.patchForm({ url })}
          />
          <Row wrap gap={1}>
            <Field
              placeholder={form.hasSecret ? labels.tokenKeep : labels.tokenPlaceholder}
              value={maskText(form.secret ?? "", labels.maskGlyph)}
              onChange={mcp.editSecret}
            />
            {form.hasSecret && (
              <Button size="compact" label={labels.removeTokenLabel} onPress={mcp.removeSecret} />
            )}
          </Row>
          <Headers mcp={mcp} form={form} stored={server?.headersSet ?? []} />
        </>
      )}
      <Limits mcp={mcp} form={form} tools={server === undefined ? [] : offeredTools(server)} />
      <div className="mt-row-1">
        <Row wrap gap={1}>
          <Button
            size="compact"
            variant="primary"
            label={labels.saveLabel}
            onPress={() => void mcp.save()}
          />
          <Button size="compact" label={labels.cancelLabel} onPress={mcp.cancelForm} />
        </Row>
      </div>
    </Card>
  );
}
