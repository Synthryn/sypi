import type { ReactElement } from "react";
import type { ForkConfig } from "../../config/domains/fork.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { fill } from "../../text/template.ts";
import { branchOfMessage, type BranchGroup } from "./model.ts";

/** What the slot hands the component: the messages of the bubble. */
export interface BranchProps {
  readonly ids: readonly string[];
}

/** The mark between the arrows: the place of a branch and how many there are. */
export const branchText = (ui: ForkConfig, index: number, total: number): string =>
  fill(ui.branchIndicator, { index: String(index + 1), total: String(total) });

/**
 * `‹ 2/3 ›` under a message where the branches of the session family differ: each arrow moves to
 * the previous or next session forked from the same message. Nothing is drawn elsewhere.
 */
export function BranchSwitch({
  client,
  groups,
  go,
  ids,
}: BranchProps & {
  readonly client: ClientStore;
  readonly groups: Store<readonly BranchGroup[]>;
  readonly go: (sessionId: string, group: BranchGroup) => void;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const all = useStore(groups, (value) => value);
  const key = useStore(client, (state) => {
    const place = branchOfMessage(state, all, state.activeSessionId ?? "", ids);
    return place === undefined
      ? ""
      : `${place.index}|${place.group.members.length}|${all.indexOf(place.group)}`;
  });
  if (key === "") return null;
  const [index = 0, total = 0, at = 0] = key.split("|").map(Number);
  const group = all[at];
  if (group === undefined) return null;
  const ui = config.fork;
  const step = (offset: number): void =>
    go(group.members[(index + offset + total) % total] ?? "", group);
  return (
    <div className="flex flex-row items-center">
      <Button
        label={ui.branchPrevious}
        lead="‹"
        iconOnly
        variant="quiet"
        size="compact"
        tabStop={false}
        testId="message-branch-previous"
        onPress={() => step(-1)}
      />
      <span className={theme.typography.chrome}>{branchText(ui, index, total)}</span>
      <Button
        label={ui.branchNext}
        lead="›"
        iconOnly
        variant="quiet"
        size="compact"
        tabStop={false}
        testId="message-branch-next"
        onPress={() => step(1)}
      />
    </div>
  );
}
