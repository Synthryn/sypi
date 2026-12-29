import { useEffect, type ReactElement } from "react";
import type { SkillEntry } from "../../runtime/skill-settings.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { EmptyState } from "../ui.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { listingTokens, type Skills } from "./model.ts";
import { fill } from "../../text/template.ts";
import { Button } from "../../ui/button.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";

function Skill({
  skills,
  skill,
  text,
  viewing,
  confirming,
  uses,
}: {
  readonly skills: Skills;
  readonly skill: SkillEntry;
  readonly viewing: boolean;
  readonly confirming: boolean;
  readonly uses: number;
  readonly text: string | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.skills;
  const lines = (text ?? "").split("\n");
  const shown = lines.slice(0, labels.previewLines);
  return (
    <Card compact>
      <Row wrap>
        <span className="text-ink">{skill.name}</span>
        <span className={skill.enabled ? "text-success" : "text-subtle"}>
          {skill.enabled ? labels.enabledLabel : labels.disabledLabel}
        </span>
        <span className="text-subtle">
          {skill.scope === "project" ? labels.projectLabel : labels.globalLabel}
        </span>
        <span className="text-subtle">
          {fill(labels.tokensLabel, { count: listingTokens(skill) })}
        </span>
        <span className="text-subtle">{fill(labels.usesLabel, { count: uses })}</span>
      </Row>
      <span className="text-subtle break-words">
        {skill.description === "" ? labels.noDescription : skill.description}
      </span>
      {skill.refused !== undefined && (
        <span className="text-danger break-words">
          {fill(labels.refusedLabel, { reason: skill.refused })}
        </span>
      )}
      {labels.showPath && skill.path !== undefined && (
        <span className="text-subtle break-words">
          {fill(labels.sourceLabel, { path: skill.path })}
        </span>
      )}
      <Row wrap>
        <Button
          size="compact"
          testId={`skill-toggle-${skill.id}`}
          label={skill.enabled ? labels.disableLabel : labels.enableLabel}
          onPress={() => void skills.setEnabled(skill.id, !skill.enabled)}
        />
        {skill.path !== undefined && (
          <Button
            size="compact"
            testId={`skill-view-${skill.id}`}
            label={viewing ? labels.hideLabel : labels.viewLabel}
            onPress={() => void skills.toggleFile(skill.id)}
          />
        )}
        {skill.path !== undefined && (
          <Button
            size="compact"
            testId={`skill-edit-${skill.id}`}
            label={labels.editLabel}
            onPress={() => skills.edit(skill.id)}
          />
        )}
        {skill.path !== undefined && !confirming && (
          <Button
            size="compact"
            testId={`skill-delete-${skill.id}`}
            label={labels.deleteLabel}
            onPress={() => skills.requestDelete(skill.id)}
          />
        )}
      </Row>
      {confirming && (
        <>
          <span className="text-danger break-words">
            {fill(labels.confirmDeleteLabel, { name: skill.name })}
          </span>
          <Row wrap>
            <Button
              size="compact"
              testId={`skill-delete-confirm-${skill.id}`}
              label={labels.confirmLabel}
              onPress={() => void skills.confirmDelete()}
            />
            <Button
              size="compact"
              testId={`skill-delete-cancel-${skill.id}`}
              label={labels.cancelLabel}
              onPress={skills.cancelDelete}
            />
          </Row>
        </>
      )}
      {viewing && (
        <span className="text-ink break-words">
          {text === undefined ? labels.unreadable : shown.join("\n")}
        </span>
      )}
    </Card>
  );
}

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
          confirming={state.confirming === skill.id}
          uses={state.uses[skill.id] ?? 0}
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
