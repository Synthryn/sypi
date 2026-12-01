import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { Input, type DirectHandle } from "sytui";
import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ProviderEntry } from "../../runtime/models.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { PaletteSheet } from "../palette/sheet.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { signInId } from "./model.ts";
import { InstallCard } from "./install-card.tsx";
import { routeSettingsOf, type Login } from "./login.ts";
import { fill } from "../../text/template.ts";

const FLOW_LABEL = {
  oauth: "flowOauth",
  "device-code": "flowDevice",
  agent: "flowAgent",
  "api-key": "flowApiKey",
  keyless: "flowKeyless",
  cloud: "flowCloud",
} as const;

function providerSources(providers: readonly ProviderEntry[], text: ModelsConfig) {
  const signedIn = providers.flatMap((provider) =>
    provider.accounts.map((account) => ({
      id: `${signInId(provider)}:${account.credentialId}`,
      label: fill(text.signOutItem, { provider: provider.label, account: account.accountId }),
      keywords: provider.id,
    })),
  );
  return [
    { id: "signedIn", title: text.groupSignedIn, items: signedIn },
    {
      id: "providers",
      title: text.groupProviders,
      items: providers.map((provider) => ({
        id: signInId(provider),
        label: provider.label,
        description: provider.refusal ?? text[FLOW_LABEL[provider.flow]],
        keywords: provider.id,
        isDisabled: provider.refusal !== undefined,
      })),
    },
  ].filter((source) => source.items.length > 0);
}

function Field({
  label,
  value,
  onChange,
  autoFocus = false,
  inSheet,
  remount,
  onSubmit,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /**
   * Takes focus as it appears, and again when focus leaves the sheet: the provider list that was
   * open before hands focus back to the page behind it as it closes, after this field took it.
   */
  readonly autoFocus?: boolean;
  /** Kept true while a field of the sheet holds focus. */
  readonly inSheet: RefObject<boolean>;
  /** A new value forces a new input: how a masked field keeps the caret at its end after each edit. */
  readonly remount?: number;
  /** Enter in the field. */
  readonly onSubmit: () => void;
}): ReactElement {
  const own = useRef<DirectHandle>(null);
  const refocus = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(refocus.current), []);
  return (
    <div className="flex flex-col">
      <span className="text-subtle">{label}</span>
      <Input
        key={remount ?? 0}
        aria-label={label}
        className="w-full text-ink bg-raised"
        autoFocus={autoFocus}
        ref={own}
        onFocusChange={(focused) => {
          inSheet.current = focused;
          if (focused || !autoFocus) return;
          refocus.current = setTimeout(() => {
            if (!inSheet.current) own.current?.focus();
          }, 0);
        }}
        value={value}
        onChange={onChange}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          onSubmit();
        }}
      />
    </div>
  );
}

/** The sign-in sheet: the provider list, then the form, the waiting screen or the result. */
export function LoginView({ login }: { readonly login: Login }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const text = config.models;
  const state = useStore(login.state, (s) => s);
  const copy = useCopy();
  const [copied, setCopied] = useState(false);
  const { gap } = theme.spacing[config.density];
  const { provider, challenge } = state;
  const named = routeSettingsOf(provider);
  const inSheet = useRef(false);
  if (state.stage === "closed") return null;
  if (state.stage === "providers") {
    return (
      <PaletteSheet
        closeOnAction={false}
        onClose={() => login.close()}
        title={text.loginTitle}
        placeholder={text.loginPlaceholder}
        emptyLabel={text.emptyLabel}
        width={text.pickerWidth}
        sources={providerSources(state.providers, text)}
        onAction={(item, source) => {
          const found = state.providers.find((entry) =>
            source.id === "signedIn"
              ? item.id.startsWith(`${signInId(entry)}:`)
              : signInId(entry) === item.id,
          );
          if (found === undefined) return;
          if (source.id === "signedIn") {
            void login.signOut(item.id.slice(signInId(found).length + 1), found);
          } else login.choose(found);
        }}
      />
    );
  }
  const button = (label: string, onClick: () => void, accent = false): ReactElement => (
    <Button
      label={label}
      variant={accent ? "primary" : "secondary"}
      iconOnly={false}
      onPress={onClick}
      onFocus={() => {
        inSheet.current = true;
      }}
    />
  );
  const copyButton = (label: string, value: string): ReactElement =>
    button(label, () => {
      copy(value);
      setCopied(true);
    });
  const flow = provider?.flow;
  const takesKey = flow === "api-key" || flow === "cloud";
  const title =
    provider === undefined ? text.loginTitle : fill(text.sheetTitle, { provider: provider.label });
  return (
    <ModalSheet label={title} title={title} onClose={() => login.close()} width={70}>
      <div className="flex flex-col">
        {state.stage === "form" && provider !== undefined && state.confirm !== undefined && (
          <div className={`flex flex-col ${gap}`}>
            <span className={`${theme.typography.strong} text-ink`}>
              {fill(text.confirmTitle, { origin: state.confirm })}
            </span>
            <span className="text-warning">{text.confirmBody}</span>
            <div className={`flex flex-row ${gap}`}>
              {button(text.confirmAllow, () => void login.allow(), true)}
              {button(text.cancelButton, () => login.decline())}
            </div>
          </div>
        )}
        {state.stage === "form" && provider !== undefined && state.install !== undefined && (
          <InstallCard
            provider={provider}
            disclosure={state.install}
            busy={state.busy}
            approve={() => void login.approveInstall()}
            decline={() => login.declineInstall()}
          />
        )}
        {state.stage === "form" &&
          provider !== undefined &&
          state.confirm === undefined &&
          state.install === undefined && (
            <div className={`flex flex-col ${gap}`}>
              <Field
                inSheet={inSheet}
                label={text.accountLabel}
                value={state.accountId}
                onChange={(value) => login.setField("accountId", value)}
                onSubmit={() => void login.submit()}
              />
              {flow !== "agent" && (
                <Field
                  inSheet={inSheet}
                  autoFocus={!takesKey}
                  label={text.modelLabel}
                  value={state.model}
                  onChange={(value) => login.setField("model", value)}
                  onSubmit={() => void login.submit()}
                />
              )}
              {named !== null
                ? named
                    .filter((name) => name !== "confirm")
                    .map((name) => (
                      <Field
                        key={name}
                        inSheet={inSheet}
                        label={fill(text.settingLabel, { name })}
                        value={state.settings[name] ?? ""}
                        onChange={(value) => login.setSetting(name, value)}
                        onSubmit={() => void login.submit()}
                      />
                    ))
                : provider.requires.length > 0 && (
                    <Field
                      inSheet={inSheet}
                      label={fill(text.optionsLabel, { requires: provider.requires.join(", ") })}
                      value={state.options}
                      onChange={(value) => login.setField("options", value)}
                      onSubmit={() => void login.submit()}
                    />
                  )}
              {takesKey && (
                <Field
                  inSheet={inSheet}
                  autoFocus
                  label={flow === "cloud" ? text.cloudLabel : text.keyLabel}
                  value={config.models.keyMask.repeat(state.secretLength)}
                  remount={state.secretLength}
                  onChange={(value) => login.editSecret(value)}
                  onSubmit={() => void login.submit()}
                />
              )}
              {provider.secretOptional && takesKey && (
                <span className="text-subtle">{text.keyOptionalHint}</span>
              )}
              {takesKey && state.storageWarning !== undefined && (
                <span className="text-warning">
                  {fill(text.storageWarning, { warning: state.storageWarning })}
                </span>
              )}
              {(provider.notes ?? []).map((note) => (
                <span
                  key={note}
                  className={note.startsWith("WARNING:") ? "text-warning" : "text-subtle"}
                >
                  {note}
                </span>
              ))}
              <div className={`flex flex-row ${gap}`}>
                {button(
                  takesKey || flow === "keyless" ? text.saveButton : text.startButton,
                  () => void login.submit(),
                  true,
                )}
                {flow === "agent" && button(text.agentUpdateButton, () => void login.updateAgent())}
                {flow === "agent" && button(text.agentRemoveButton, () => void login.removeAgent())}
                {button(text.cancelButton, () => void login.back())}
              </div>
            </div>
          )}
        {state.stage === "challenge" && challenge !== undefined && (
          <div className={`flex flex-col ${gap}`}>
            <span className="text-ink">
              {flow === "agent"
                ? config.models.agentInstruction
                : flow === "device-code"
                  ? text.deviceInstruction
                  : text.oauthInstruction}
            </span>
            <span className="text-subtle">{text.addressLabel}</span>
            <span className="text-accent">{challenge.url}</span>
            {copyButton(text.copyAddress, challenge.url)}
            {challenge.userCode !== undefined && (
              <>
                <span className="text-subtle">{text.codeLabel}</span>
                <span
                  className={`${theme.typography.title} ${theme.typography.strong} text-accent bg-raised px-2 ${theme.radius.card}`}
                >
                  {challenge.userCode}
                </span>
                {copyButton(text.copyCode, challenge.userCode)}
              </>
            )}
            {copied && <span className="text-success">{text.copied}</span>}
            {flow === "device-code" || flow === "agent" ? (
              state.busy && <span className="text-subtle">{text.waiting}</span>
            ) : (
              <>
                <Field
                  inSheet={inSheet}
                  autoFocus
                  label={text.pasteLabel}
                  value={state.code}
                  onChange={(value) => login.setField("code", value)}
                  onSubmit={() => void login.finish()}
                />
                {button(text.finishButton, () => void login.finish(), true)}
              </>
            )}
            {button(text.cancelButton, () => void login.back())}
          </div>
        )}
        {state.stage === "done" && state.message !== undefined && (
          <span className="text-success">{state.message}</span>
        )}
        {state.busy && flow !== "device-code" && flow !== "agent" && (
          <span className="text-subtle">{text.working}</span>
        )}
        {state.error !== undefined && <span className="text-danger">{state.error}</span>}
      </div>
    </ModalSheet>
  );
}
