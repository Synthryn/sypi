import { useEffect, type ReactElement } from "react";
import type { SkillEntry } from "../../runtime/skill-settings.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Row } from "../extensions/kit.tsx";
import { EmptyState } from "../ui.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import type { Skills } from "./model.ts";
import { fill } from "../../text/template.ts";

function Skill({
  skills,
  skill,
  text,
  viewing,
}: {
  readonly skills: Skills;
  readonly skill: SkillEntry;
  readonly viewing: boolean;
  readonly text: string | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.skills;
  const lines = (text ?? "").split("\n");
  const shown = lines.slice(0, labels.previewLines);
  return (
    <Card>
      <Row>
        <span className="text-ink">{skill.name}</span>
        <span className={skill.enabled ? "text-success" : "text-subtle"}>
          {skill.enabled ? labels.enabledLabel : labels.disabledLabel}
        </span>
        <span className="text-subtle">
          {skill.scope === "project" ? labels.projectLabel : labels.globalLabel}
        </span>
      </Row>
      <span className="text-subtle break-words">
        {skill.description === "" ? labels.noDescription : skill.description}
      </span>
      {labels.showPath && skill.path !== undefined && (
        <span className="text-subtle break-words">
          {fill(labels.sourceLabel, { path: skill.path })}
        </span>
      )}
      <Row>
        <Btn
          testId={`skill-toggle-${skill.id}`}
          label={skill.enabled ? labels.disableLabel : labels.enableLabel}
          onClick={() => void skills.setEnabled(skill.id, !skill.enabled)}
        />
        {skill.path !== undefined && (
          <Btn
            testId={`skill-view-${skill.id}`}
            label={viewing ? labels.hideLabel : labels.viewLabel}
            onClick={() => void skills.toggleFile(skill.id)}
          />
        )}
      </Row>
      {viewing && (
        <span className="text-ink break-words">
          {text === undefined ? labels.unreadable : shown.join("\n")}
        </span>
      )}
    </Card>
  );
}

/** The skills list: description and source of each, turned on or off, and its file on request. */
export function SkillsManager({ skills }: { readonly skills: Skills }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.skills;
  const state = useStore(skills.state, (s) => s);
  useEffect(() => {
    void skills.refresh();
  }, [skills]);
  return (
    <div className={`flex flex-col ${theme.spacing[config.density].gap}`}>
      {state.error !== undefined && <span className="text-danger">{state.error}</span>}
      {state.skills.length === 0 && state.status === "ready" && (
        <EmptyState title={labels.emptyLabel} text={labels.emptyHint} />
      )}
      {state.skills.map((skill) => (
        <Skill
          key={skill.id}
          skills={skills}
          skill={skill}
          viewing={state.viewing?.id === skill.id}
          text={state.viewing?.id === skill.id ? state.viewing.text : undefined}
        />
      ))}
    </div>
  );
}

export function SkillsSheet({ skills }: { readonly skills: Skills }): ReactElement | null {
  const { config } = useEnvironment();
  const open = useStore(skills.state, (s) => s.open);
  if (!open) return null;
  return (
    <ModalSheet label="Skills" title={config.skills.title} onClose={skills.close} width={90}>
      <SkillsManager skills={skills} />
    </ModalSheet>
  );
}
