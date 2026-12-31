import type { ReactElement } from "react";
import type { Bundle } from "../../../../../packages/runtime/src/plugins/bundle-dirs.ts";
import type { BundleView } from "../../../../../packages/runtime/src/plugins/bundle-host.ts";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { maskedLength } from "../../../../../packages/runtime/src/redaction/redactor.ts";
import { SECRET_NAME } from "../../../../../packages/runtime/src/redaction/structured.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { holdsSecret } from "../../redaction.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { Badge } from "../../ui/index.ts";
import { Row } from "../../ui/layout.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { launchLine, shownWord } from "../mcp/launch.ts";

const named = (line: string, names: readonly string[]): string[] =>
  names.length === 0 ? [] : [fill(line, { names: names.map(shownWord).join(", ") })];

/** Names whose value is hidden here even where it may be harmless: that it is set still shows. */
const KEY_NAME = /pass|pwd|key/iu;

/** Everything a bundle adds, a line each: names, whole commands and the variables of its servers. */
function contentLines(bundle: Bundle, config: SypiConfig): string[] {
  const text = config.pluginBundles;
  const variable = (server: string, name: string, value: string): string => {
    const secret =
      SECRET_NAME.test(name) || KEY_NAME.test(name) || holdsSecret(`${name}=${value}`, config);
    return fill(secret ? text.hiddenVariableLine : text.variableLine, {
      server: showForApproval(server),
      name: showForApproval(name),
      value: secret ? maskedLength(value) : shownWord(value),
    });
  };
  return [
    ...named(
      text.skillsLine,
      bundle.skills.map((skill) => skill.name),
    ),
    ...named(text.commandsLine, bundle.commands),
    ...named(text.rulesLine, bundle.rules),
    ...bundle.hooks.map((hook) =>
      fill(text.hookLine, { event: hook.event, command: showForApproval(hook.command) }),
    ),
    ...bundle.mcpServers.flatMap((server) => [
      fill(text.serverLine, {
        name: showForApproval(server.name),
        command:
          server.kind === "remote"
            ? showForApproval(server.url)
            : launchLine(server.command, server.argv),
      }),
      ...(server.kind === "remote"
        ? []
        : Object.entries(server.env).map(([name, value]) => variable(server.name, name, value))),
    ]),
  ];
}

/** One bundle: its state, and under review or once enabled all that it adds. */
export function BundleCard({
  view: { bundle, state, changed },
  reviewing,
  review,
  enable,
  disable,
}: {
  readonly view: BundleView;
  readonly reviewing: boolean;
  readonly review: (open: boolean) => void;
  readonly enable: () => void;
  readonly disable: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.pluginBundles;
  const enabled = state === "enabled";
  const gate = useGrantGate(JSON.stringify([reviewing, bundle]));
  const title = (
    <span className="font-bold break-words">
      {showForApproval(`${bundle.id} ${bundle.version}`)}
    </span>
  );
  return (
    <Card compact>
      <Row wrap>
        {!reviewing && title}
        <Badge tone={enabled ? "success" : "muted"}>
          {enabled ? text.enabledText : text.disabledText}
        </Badge>
        <div className="flex-1" />
        {enabled ? (
          <Button
            size="compact"
            testId="bundle-disable"
            label={text.disableLabel}
            onPress={disable}
          />
        ) : (
          <Button
            size="compact"
            testId="bundle-review"
            label={text.enableLabel}
            onPress={() => review(true)}
          />
        )}
      </Row>
      <GrantText gate={gate}>
        {reviewing && title}
        {bundle.description !== "" && (
          <span className="text-subtle break-words">{showForApproval(bundle.description)}</span>
        )}
        {changed && <span className="text-warning">{text.changedText}</span>}
        <span className="text-subtle">
          {fill(text.contents, {
            skills: bundle.skills.length,
            commands: bundle.commands.length,
            rules: bundle.rules.length,
            hooks: bundle.hooks.length,
            servers: bundle.mcpServers.length,
          })}
        </span>
        {(reviewing || enabled) &&
          contentLines(bundle, config).map((line, at) => (
            <span key={at} className="break-words">
              {line}
            </span>
          ))}
        {reviewing &&
          bundle.notes.map((note) => (
            <span key={note} className="text-subtle break-words">
              {showForApproval(note)}
            </span>
          ))}
      </GrantText>
      {reviewing && !enabled && (
        <Row wrap>
          <GrantButton
            size="compact"
            testId="bundle-enable"
            rest={gate.rest}
            label={text.confirmLabel}
            onPress={() => gate.allow(enable)}
          />
          <Button
            size="compact"
            testId="bundle-cancel"
            label={text.cancelLabel}
            onPress={() => review(false)}
          />
        </Row>
      )}
    </Card>
  );
}
