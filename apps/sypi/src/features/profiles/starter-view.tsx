import { testIdKey } from "../../ui/test-id.ts";
import type { ReactElement } from "react";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { Starter, StarterOffer } from "../../runtime/grants.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { gap, px } from "../../ui/space.ts";
import { describeSelector } from "../grants/describe.ts";
import type { EditorPage } from "./editor-page.ts";

const LINE: Readonly<Record<Starter | "none", keyof ProfileEditorConfig>> = {
  none: "startBlank",
  Review: "startReview",
  Planning: "startPlanning",
  General: "startGeneral",
};

/** What a new profile may start from, each named by the permission level it asks for. */
export function StarterChoices({
  page,
  chosen,
  onPick,
}: {
  readonly page: EditorPage;
  readonly chosen: number;
  /** Keyboard focus goes back to the name field after a pointer press. */
  readonly onPick: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  return (
    <div className="flex flex-col pt-row-1">
      <span className="text-subtle">{text.startHeading}</span>
      {page.starters().map((starter, at) => (
        <ListRow
          key={starter}
          plain="inset"
          title={String(text[LINE[starter]])}
          testId={`profile-starter-${testIdKey(starter)}`}
          selected={at === chosen}
          tabStop={false}
          onPress={() => {
            page.chooseStarter(at);
            onPick();
          }}
        >
          <span className="text-primary">{at === chosen ? theme.icons.prompt : " "}</span>
          <span className="text-ink flex-1 min-w-0 break-words">{String(text[LINE[starter]])}</span>
        </ListRow>
      ))}
      <span className="text-subtle">{text.startHint}</span>
    </div>
  );
}

/** What the starter profile just made would be allowed to do: nothing is granted until this is confirmed. */
export function StarterOfferPanel({
  page,
  offer,
}: {
  readonly page: EditorPage;
  readonly offer: StarterOffer;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  return (
    <div className={`flex flex-col flex-1 min-h-0 ${px(1)} overflow-y-auto`}>
      <span className={`${theme.typography.strong} text-primary`}>
        {fill(text.starterGrantHeading, { starter: offer.starter })}
      </span>
      {offer.selectors.length === 0 && <span className="text-ink">{text.starterGrantNone}</span>}
      {offer.selectors.map((selector) => (
        <span key={JSON.stringify(selector)} className="text-ink break-words">
          {describeSelector(selector, config.grants)}
        </span>
      ))}
      <span className="text-warning break-words">{offer.risk}</span>
      <div className={`flex flex-row ${gap(1)}`}>
        <Button
          testId="profile-starter-grant"
          variant="primary"
          label={text.starterGrantLabel}
          onPress={() => void page.confirmStarter()}
        />
        <Button
          testId="profile-starter-skip"
          label={text.starterSkipLabel}
          onPress={() => page.closePreview()}
        />
      </div>
    </div>
  );
}
