import { useEffect, type ReactElement } from "react";
import { Dialog, Modal, ModalOverlay } from "sytui";
import type { SkillEntry } from "../../runtime/skill-settings.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, fill, Row } from "../extensions/kit.tsx";
import { IconButton } from "../../ui/button.tsx";
import type { Skills } from "./model.ts";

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
          label={skill.enabled ? labels.disableLabel : labels.enableLabel}
          onClick={() => void skills.setEnabled(skill.id, !skill.enabled)}
        />
        {skill.path !== undefined && (
          <Btn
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
export function SkillsManager({
  skills,
  onClose,
}: {
  readonly skills: Skills;
  readonly onClose?: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.skills;
  const state = useStore(skills.state, (s) => s);
  useEffect(() => {
    void skills.refresh();
  }, [skills]);
  return (
    <div className={`flex flex-col ${theme.spacing[config.density].gap} px-2`}>
      <Row>
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {labels.title}
        </span>
        <div className="flex-1" />
        {onClose !== undefined && (
          <IconButton icon="close" variant="quiet" label={labels.closeLabel} onPress={onClose} />
        )}
      </Row>
      {state.error !== undefined && <span className="text-danger">{state.error}</span>}
      {state.skills.length === 0 && state.status === "ready" && (
        <span className="text-subtle">{labels.emptyLabel}</span>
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
  const open = useStore(skills.state, (s) => s.open);
  if (!open) return null;
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && skills.close()}>
      <Modal className="w-full h-full bg-canvas">
        <Dialog aria-label="Skills" className="flex flex-col h-full w-full overflow-y-auto">
          <SkillsManager skills={skills} onClose={skills.close} />
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
