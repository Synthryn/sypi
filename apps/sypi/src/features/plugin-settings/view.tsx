import { useEffect, type ReactElement } from "react";
import type { PluginSettingField } from "../../../../../packages/protocol/src/schemas/plugin-settings.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Field, fill, Row } from "../extensions/kit.tsx";
import { cardKey, inputKey, type PluginSettings, type SettingsCard } from "./model.ts";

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
      <Btn
        accent={on}
        label={on ? labels.onLabel : labels.offLabel}
        onClick={() => settings.edit(card, field, !on)}
      />
    );
  } else if (field.kind === "choice") {
    control = (
      <Row>
        {field.choices.map((choice) => (
          <Btn
            key={choice}
            accent={effective === choice}
            label={choice}
            onClick={() => settings.edit(card, field, choice)}
          />
        ))}
      </Row>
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
    <div className={`flex flex-col ${theme.spacing[config.density].gap} px-2`}>
      <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
        {labels.title}
      </span>
      <span className="text-subtle break-words">{labels.intro}</span>
      {state.error !== undefined && <span className="text-danger break-words">{state.error}</span>}
      {state.notice !== undefined && <span className="text-success">{state.notice}</span>}
      {state.cards.map((card) => (
        <Card key={cardKey(card)} spaced heading={fill(labels.cardTitle, { package: card.name })}>
          {card.fields.map((field) => (
            <FieldRow key={field.id} settings={settings} card={card} field={field} />
          ))}
          <Row>
            <Btn accent label={labels.saveLabel} onClick={() => void settings.save(card)} />
          </Row>
        </Card>
      ))}
    </div>
  );
}
