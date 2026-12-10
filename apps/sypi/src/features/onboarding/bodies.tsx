import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { describeSelector } from "../grants/describe.ts";
import { Chip } from "../../ui/surfaces.tsx";
import type { Flow } from "./flow.ts";
import type { OnboardingPage } from "./page.ts";
import { Btn, Panel } from "./parts.tsx";
import { fill } from "../../text/template.ts";

type Selector = NonNullable<Flow["created"]>["offer"]["selectors"][number];
type Group = "files" | "commands" | "tools";

const groupOf = (selector: Selector): Group =>
  selector.family === "file" ? "files" : selector.family === "command" ? "commands" : "tools";
/** Reads change nothing; everything else is a permission to act without asking. */
const changes = (selector: Selector): boolean =>
  selector.family !== "file" || selector.operations.some((op) => op !== "read");

/** What the starter asks for in plain groups, what is granted now, and the buttons that confirm it. */
export function GrantsBody({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const granted = flow.grants ?? [];
  const selectors = flow.created?.offer.selectors ?? [];
  const groups = (["files", "commands", "tools"] as const).flatMap((group) => {
    const inGroup = selectors.filter((selector) => groupOf(selector) === group);
    if (inGroup.length === 0) return [];
    const careful = inGroup.some(changes);
    const sentence =
      group === "files"
        ? careful
          ? text["grantsGroupFilesWrite"]
          : text["grantsGroupFilesRead"]
        : group === "commands"
          ? text["grantsGroupCommandsText"]
          : text["grantsGroupToolsText"];
    const heading =
      group === "files"
        ? text["grantsGroupFiles"]
        : group === "commands"
          ? text["grantsGroupCommands"]
          : text["grantsGroupTools"];
    return [
      {
        group,
        careful,
        sentence: sentence ?? "",
        heading: heading ?? "",
        count: inGroup.length,
      },
    ];
  });
  return (
    <>
      {flow.created === undefined ? (
        <span className="text-ink">{text["grantsNoStarter"]}</span>
      ) : (
        <Panel
          heading={fill(text["grantsStarter"] ?? "", {
            starter: flow.created.offer.starter,
          })}
        >
          {groups.map(({ group, careful, sentence, heading }) => (
            <div key={group} data-testid={`onboarding-grants-${group}`} className="flex flex-col">
              <div className="flex flex-row items-center gap-2">
                <span className="text-ink">{heading}</span>
                <Chip
                  text={(careful ? text["grantsCareChip"] : text["grantsSafeChip"]) ?? ""}
                  tone={careful ? "warning" : "success"}
                />
              </div>
              <span className="text-subtle break-words">{sentence}</span>
            </div>
          ))}
          <span className="text-warning break-words">
            {fill(text["grantsRisk"] ?? "", { risk: flow.created.offer.risk })}
          </span>
          <span className="text-success break-words">{text["grantsSafeNote"]}</span>
          {flow.details && (
            <>
              <span className="text-subtle">{text["grantsRequested"]}</span>
              {selectors.map((selector) => (
                <span key={JSON.stringify(selector)} className="text-ink break-words">
                  {describeSelector(selector, config.grants)}
                </span>
              ))}
            </>
          )}
          <div className="flex flex-row gap-2">
            {!flow.confirmed && (
              <Btn
                testId="onboarding-grants-confirm"
                variant="primary"
                label={text["grantsConfirm"] ?? ""}
                onPress={() => void page.confirmStarter()}
              />
            )}
            <Btn
              testId="onboarding-grants-details"
              variant="quiet"
              label={(flow.details ? text["grantsHideDetails"] : text["grantsShowDetails"]) ?? ""}
              onPress={() => page.toggleDetails()}
            />
          </div>
        </Panel>
      )}
      {flow.details || granted.length > 0 ? (
        <Panel heading={text["grantsEffective"]}>
          {granted.length === 0 && <span className="text-ink">{text["grantsNone"]}</span>}
          {granted.map((grant) => (
            <span key={grant.id} className="text-ink break-words">
              {describeSelector(grant.selector, config.grants)}
            </span>
          ))}
        </Panel>
      ) : (
        <span className="text-subtle">{text["grantsNone"]}</span>
      )}
    </>
  );
}

/** The preview of a profile import: what is taken, what is left, and the buttons that decide. */
export function ImportPreview({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement | null {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  if (flow.preview === undefined) return null;
  const sections = [
    ["importTaken", flow.preview.mapped],
    ["importLeft", flow.preview.unsupported],
    ["importSecrets", flow.preview.secretReferences],
    ["importServers", flow.preview.servers.map((server) => server.id)],
  ] as const;
  return (
    <>
      <span className="text-success">{text["importNothing"]}</span>
      {sections.map(([heading, items]) =>
        items.length === 0 ? null : (
          <Panel key={heading} heading={text[heading]}>
            {items.map((item) => (
              <span key={item} className="text-ink break-words">
                {item}
              </span>
            ))}
          </Panel>
        ),
      )}
      <div className="flex flex-row gap-2">
        <Btn
          testId="onboarding-import-confirm"
          variant="primary"
          label={text["importConfirm"] ?? ""}
          onPress={() => void page.confirmImport()}
        />
        <Btn
          testId="onboarding-import-cancel"
          label={text["importCancel"] ?? ""}
          onPress={() => page.cancelImport()}
        />
      </div>
    </>
  );
}
