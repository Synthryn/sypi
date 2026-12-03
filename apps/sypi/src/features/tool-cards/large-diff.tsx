import { useState, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { DiffBody } from "./diff-body.tsx";

/** Added and removed lines of a diff, headers (`+++`, `---`) not counted. */
export function countChanges(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}

/** What an edit card shows for a diff over `diff.modalLines`: its size and a button for the full-screen view. */
export function LargeDiff({ diff }: { readonly diff: string }): ReactElement {
  const { config, theme } = useEnvironment();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState(config.tools.diffMode);
  const { added, removed } = countChanges(diff);
  const { gap } = theme.spacing[config.density];
  const labels = config.diff;
  const choice = (value: "unified" | "split", label: string): ReactElement => (
    <Button
      label={label}
      variant={mode === value ? "primary" : "quiet"}
      onPress={() => setMode(value)}
    />
  );
  return (
    <div className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}>
      <span className="text-subtle">
        {labels.summary.replace("{added}", String(added)).replace("{removed}", String(removed))}
      </span>
      <Button
        label={labels.openLabel}
        size="compact"
        variant="quiet"
        iconOnly={false}
        testId="diff-open"
        onPress={() => setOpen(true)}
      />
      {open && (
        <ModalSheet
          label={labels.modalTitle}
          title={labels.modalTitle}
          onClose={() => setOpen(false)}
          width={120}
          footer={
            <>
              {choice("unified", labels.unifiedLabel)}
              {choice("split", labels.splitLabel)}
            </>
          }
        >
          <DiffBody diff={diff} mode={mode} />
        </ModalSheet>
      )}
    </div>
  );
}
