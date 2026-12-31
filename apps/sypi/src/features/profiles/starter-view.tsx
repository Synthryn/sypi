import { testIdKey } from "../../ui/test-id.ts";
import type { ReactElement } from "react";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { Starter, StarterOffer } from "../../runtime/grants.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { describeSelector } from "../grants/describe.ts";
import { ReadingSheet } from "../reading-sheet.tsx";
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

/** What the starter profile just made would be allowed to do: nothing is granted until this was read and confirmed. */
export function StarterOfferSheet({
  page,
  offer,
  notice,
}: {
  readonly page: EditorPage;
  readonly offer: StarterOffer;
  /** Why the last attempt was refused; the page's own notice lies under the sheet. */
  readonly notice: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  const title = fill(text.starterGrantHeading, { starter: offer.starter });
  const gate = useGrantGate(JSON.stringify(offer));
  return (
    <ReadingSheet
      label={title}
      title={title}
      width={config.extensions.reviewWidth}
      onClose={() => page.closePreview()}
      {...(notice === undefined || notice === ""
        ? {}
        : { pinned: <span className="text-warning break-words">{notice}</span> })}
      footer={
        <>
          <Button
            testId="profile-starter-skip"
            variant="cancel"
            label={text.starterSkipLabel}
            onPress={() => page.closePreview()}
          />
          <GrantButton
            testId="profile-starter-grant"
            autoFocus
            rest={gate.rest}
            label={text.starterGrantLabel}
            onPress={() => gate.allow(() => void page.confirmStarter())}
          />
        </>
      }
    >
      <GrantText gate={gate} className={theme.spacing[config.density].gap}>
        <div className="flex flex-col">
          {offer.selectors.length === 0 && (
            <span className="text-ink">{text.starterGrantNone}</span>
          )}
          {offer.selectors.map((selector) => (
            <span key={JSON.stringify(selector)} className="text-ink break-words">
              {describeSelector(selector, config.grants)}
            </span>
          ))}
        </div>
        <span className="text-warning break-words">{offer.risk}</span>
      </GrantText>
    </ReadingSheet>
  );
}
