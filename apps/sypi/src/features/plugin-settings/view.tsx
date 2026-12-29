import { useEffect, type ReactElement } from "react";
import type { PluginSettingField } from "../../../../../packages/protocol/src/schemas/plugin-settings.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Segmented } from "../../ui/segmented.tsx";
import { cardKey, inputKey, type PluginSettings, type SettingsCard } from "./model.ts";
import { fill } from "../../text/template.ts";
import { Button } from "../../ui/button.tsx";
import { Card, SectionHeader } from "../../ui/surfaces.tsx";
import { gapY } from "../../ui/space.ts";
import { Row } from "../../ui/layout.tsx";
import { Field } from "../../ui/fields.tsx";

function FieldRow({
  settings,
  card,
  field,
}: {
  readonly settings: PluginSettings;
  readonly card: SettingsCard;
  readonly field: PluginSettingField;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginSettings;
  const typed = useStore(settings.state, (s) => s.inputs[inputKey(card, field)]);
  const saved = card.saved[field.id];
  const effective = typed ?? saved ?? field.default;
  let control: ReactElement;
  if (field.kind === "boolean") {
    const on = effective === true;
    control = (
      <Segmented
        label={field.label}
        value={on ? "on" : "off"}
        segments={[
          { id: "on", label: labels.onLabel },
          { id: "off", label: labels.offLabel },
        ]}
        onChange={(id) => settings.edit(card, field, id === "on")}
      />
    );
  } else if (field.kind === "choice") {
    control = (
      <Segmented
        label={field.label}
        value={typeof effective === "string" ? effective : ""}
        segments={field.choices.map((choice) => ({
          id: choice,
          label: choice,
        }))}
        onChange={(id) => settings.edit(card, field, id)}
      />
    );
  } else {
    control = (
      <Field
        value={
          typeof typed === "string"
            ? typed
            : typeof saved === "string" || typeof saved === "number"
              ? String(saved)
              : ""
        }
        placeholder={
          field.default === undefined
            ? field.label
            : fill(labels.defaultHint, { value: String(field.default) })
        }
        reserve={4}
        onChange={(text) => settings.edit(card, field, text)}
        onSubmit={() => void settings.save(card)}
      />
    );
  }
  return (
    <div className="flex flex-col">
      <span className={`${theme.typography.strong} text-ink`}>{field.label}</span>
      {control}
      {field.help !== undefined && <span className="text-subtle break-words">{field.help}</span>}
    </div>
  );
}

/** A form per installed, enabled package that declares settings; nothing at all when none does. */
export function PluginSettingsSection({
  settings,
}: {
  readonly settings: PluginSettings;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const labels = config.pluginSettings;
  const state = useStore(settings.state, (s) => s);
  useEffect(() => {
    void settings.refresh();
    return settings.hide;
  }, [settings]);
  if (state.cards.length === 0 && state.error === undefined) return null;
  return (
    <div className={`flex flex-col ${theme.spacing[config.density].gap}`}>
      <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
        {labels.title}
      </span>
      <span className="text-subtle break-words">{labels.intro}</span>
      {state.error !== undefined && <span className="text-danger break-words">{state.error}</span>}
      {state.notice !== undefined && <span className="text-success">{state.notice}</span>}
      {state.cards.map((card) => (
        <Card compact key={cardKey(card)} className={gapY(1)}>
          <SectionHeader title={fill(labels.cardTitle, { package: card.name })} />
          {card.fields.map((field) => (
            <FieldRow key={field.id} settings={settings} card={card} field={field} />
          ))}
          <Row wrap>
            <Button
              size="compact"
              variant={state.cards.length === 1 ? "primary" : "secondary"}
              label={labels.saveLabel}
              onPress={() => void settings.save(card)}
            />
          </Row>
        </Card>
      ))}
    </div>
  );
}
