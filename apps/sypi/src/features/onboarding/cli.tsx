import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "@synthryn/sytui";
import type { ModelEntry, ModelsSource, ProviderEntry } from "../../runtime/models.ts";
import { Slot } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import { fill } from "../../text/template.ts";
import { announce } from "../linear/announce.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { methodLabel } from "../models/login-sources.ts";
import { tokensText } from "../models/model.ts";
import { CliWelcome } from "../transcript/cli-welcome.tsx";
import { CliList, type Option } from "./cli-list.tsx";
import type { OnboardingPage } from "./page.ts";

type Step = "provider" | "model" | "done";

interface Choice extends Option {
  /** Set when the account already lists the model; only then can it be selected here. */
  readonly entry?: ModelEntry;
}

/** What a provider answers with: its signed-in models, else the ones it offers before any account. */
function choicesFor(
  entries: readonly ModelEntry[],
  provider: ProviderEntry | undefined,
  contextText: string,
): readonly Choice[] {
  const own = entries.filter((entry) => entry.provider === provider?.id);
  if (own.length > 0)
    return own.map((entry) => ({
      id: entry.key,
      label: entry.name,
      sub:
        entry.contextWindow === null
          ? ""
          : fill(contextText, { context: tokensText(entry.contextWindow) }),
      entry,
    }));
  return (provider?.models ?? []).map((m) => ({ id: m.id, label: m.name, sub: "" }));
}

/** Moves a cursor up or down a list of `size`, round the ends; undefined for other keys. */
const moved = (key: string, at: number, size: number): number | undefined =>
  size === 0
    ? undefined
    : key === "ArrowDown"
      ? (at + 1) % size
      : key === "ArrowUp"
        ? (at + size - 1) % size
        : undefined;

const Ask = ({ line }: { readonly line: string | undefined }): ReactElement => (
  <span className="px-col-2 font-bold text-primary break-words">{line}</span>
);

const Answer = ({ line }: { readonly line: string }): ReactElement => (
  <div className="flex flex-row w-full">
    <span className="shrink-0 whitespace-pre text-subtle">{"    \u203a "}</span>
    <span className="flex-1 min-w-0 break-words">{line}</span>
  </div>
);

/**
 * First-run setup in the Minimal presentation: a CLI session whose transcript asks the questions
 * (provider, model, start) with the choices listed under the prompt, answered with the arrows and Enter.
 */
export function CliOnboarding({
  page,
  app,
  models,
}: {
  readonly page: OnboardingPage;
  readonly app: AppStore;
  readonly models: ModelsSource;
}): ReactElement {
  const { config, actions } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const text = config.onboarding.text;
  const [step, setStep] = useState<Step>("provider");
  const [at, setAt] = useState(0);
  const [providers, setProviders] = useState<readonly ProviderEntry[]>([]);
  const [entries, setEntries] = useState<readonly ModelEntry[]>([]);
  const [provider, setProvider] = useState<ProviderEntry | undefined>(undefined);
  const [model, setModel] = useState<Choice | undefined>(undefined);
  const field = useRef<DirectHandle>(null);
  useLayoutEffect(() => field.current?.focus(), []);
  useEffect(() => {
    let live = true;
    void page.providers().then((found) => live && setProviders(found));
    return () => {
      live = false;
    };
  }, [page]);
  // Read on reaching the model step: signing in to a provider is what makes its models appear.
  useEffect(() => {
    let live = true;
    if (step === "model")
      void models.models().then((listing) => live && listing.ok && setEntries(listing.models));
    return () => {
      live = false;
    };
  }, [models, step]);

  const choices = choicesFor(entries, provider, text["cliContext"] ?? "");
  const picks: readonly Option[] =
    step === "provider"
      ? providers.map((p) => ({
          id: `${p.id}-${p.method ?? ""}-${p.label}`,
          label: p.label,
          sub: methodLabel(p, config.models),
        }))
      : step === "model"
        ? choices
        : [{ id: "go", label: text["cliStart"] ?? "", sub: text["cliStartNote"] ?? "" }];

  const choose = (): void => {
    if (step === "provider") {
      const picked = providers[at];
      if (picked === undefined) return;
      setProvider(picked);
    } else if (step === "model") {
      const picked = choices[at];
      // A provider that lists no model before sign-in has nothing to choose: go on, /models picks later.
      if (picked === undefined && choices.length > 0) return;
      setModel(picked);
      if (picked?.entry !== undefined) void models.select(picked.entry, undefined, true);
    } else return page.skipAll();
    setStep(step === "provider" ? "model" : "done");
    setAt(0);
  };
  const onKeyDown = (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
    preventDefault(): void;
    stopPropagation(): void;
  }): void => {
    if (event.modifiers.length > 0) return;
    const to = moved(event.key, at, picks.length);
    if (to !== undefined) setAt(to);
    else if (event.key === "Enter") choose();
    else if (event.key === "Escape") page.skipAll();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const question =
    step === "provider"
      ? text["cliProvider"]
      : step === "model"
        ? text["cliModel"]
        : text["cliDone"];
  const linear = config.appearance.linear;
  // Linear mode draws no page: each question says itself as it opens, with the keys that answer.
  useEffect(() => {
    if (!linear) return;
    const how = "The arrows move between choices, Enter picks one, Escape skips setup.";
    announce(`${text["welcomeTitle"] ?? ""}. ${question ?? ""} ${how}`);
  }, [linear, question, text]);

  const notice = `${text["welcomeTitle"] ?? ""}. ${text["welcomeTime"] ?? ""}.`;
  return (
    <div data-testid="onboarding-cli" className="flex flex-col flex-1 min-h-0 w-full">
      <CliWelcome app={app} actions={actions} notices={[notice]} />
      <Ask line={text["cliProvider"]} />
      {step !== "provider" && (
        <>
          <Answer line={provider?.label ?? ""} />
          <div className="pt-row-1 flex flex-col">
            <Ask line={text["cliModel"]} />
          </div>
        </>
      )}
      {step === "done" && (
        <>
          {model !== undefined && <Answer line={model.label} />}
          <div className="pt-row-1 flex flex-col">
            <Ask line={text["cliDone"]} />
          </div>
        </>
      )}
      <div className="pt-row-1 flex flex-col shrink-0">
        <Slot id="statusline" />
      </div>
      <div className="flex flex-row w-full">
        <span className="shrink-0 whitespace-pre font-bold text-primary">{"  \u276f "}</span>
        <span className="flex-1 min-w-0 truncate italic text-subtle">
          {step === "done" ? text["cliStartHint"] : text["cliHints"]}
        </span>
        <div className="absolute" style={{ width: "1rem", height: "1rem" }}>
          <TextArea
            ref={field}
            aria-label={linear ? (question ?? "") : ""}
            isReadOnly
            className={() => "h-[1rem] w-full"}
            value=""
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
      <CliList items={picks} at={at} columns={columns} />
    </div>
  );
}
