import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Capped } from "../../ui/rounded.tsx";
import { ReadOnlyBox, TextBox } from "../../ui/text-box.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { PaletteSheet } from "../palette/sheet.tsx";
import { LoginNotes } from "./login-notes.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { signInId } from "./model.ts";
import { InstallCard } from "./install-card.tsx";
import { LoginDone } from "./login-done.tsx";
import { providerSources } from "./login-sources.ts";
import { routeSettingsOf } from "./login-route.ts";
import type { Login } from "./login.ts";
import { fill } from "../../text/template.ts";

function Field({
  label,
  testId,
  value,
  onChange,
  autoFocus = false,
  inSheet,
  remount,
  onSubmit,
  placeholder,
}: {
  readonly label: string;
  readonly testId: string;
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
  readonly placeholder?: string;
}): ReactElement {
  const own = useRef<DirectHandle>(null);
  const refocus = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(refocus.current), []);
  return (
    <TextBox
      key={remount ?? 0}
      label={label}
      testId={testId}
      value={value}
      onChange={onChange}
      onSubmit={onSubmit}
      autoFocus={autoFocus}
      handle={own}
      {...(placeholder === undefined ? {} : { placeholder })}
      onFocusChange={(focused) => {
        inSheet.current = focused;
        if (focused || !autoFocus) return;
        refocus.current = setTimeout(() => {
          if (!inSheet.current) own.current?.focus();
        }, 0);
      }}
    />
  );
}

/** The body's fixed height: every step as tall as the provider list, whose sheet keeps 12 rows of chrome. */
const BODY_ROWS = 28;
const SHEET_CHROME = 12;

/** The sign-in sheet: the provider list, then the form, the waiting screen or the result. */
export function LoginView({ login }: { readonly login: Login }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const text = config.models;
  const state = useStore(login.state, (s) => s);
  const customFile = useStore(login.customFile.state, (s) => s);
  const copy = useCopy();
  const [copied, setCopied] = useState(false);
  const { gap } = theme.spacing[config.density];
  const { provider, challenge } = state;
  const named = routeSettingsOf(provider);
  const inSheet = useRef(false);
  const { rows } = useRenderContext().viewport;
  if (state.stage === "closed") return null;
  if (state.stage === "providers") {
    return (
      <PaletteSheet
        closeOnAction={false}
        onClose={() => login.close()}
        title={text.loginTitle}
        placeholder={text.loginPlaceholder}
        emptyLabel={state.loading ? text.providersLoading : text.emptyLabel}
        width={text.pickerWidth}
        sources={providerSources(state.providers, text, customFile)}
        onAction={(item, source) => {
          if (source.id === "customFile") return void login.customFile.act(item.id);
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
  if (state.stage === "form" && state.choosingModel && provider?.models !== undefined) {
    return (
      <PaletteSheet
        key="sign-in-models"
        closeOnAction={false}
        onClose={() => login.chooseModel(false)}
        title={text.modelListTitle}
        placeholder={text.modelListPlaceholder}
        emptyLabel={text.emptyLabel}
        width={text.pickerWidth}
        sources={[
          {
            id: "models",
            rowPrefix: "login-model-row",
            items: provider.models.map((model) => ({
              id: model.id,
              icon: "gem",
              label: model.name,
              ...(model.name === model.id ? {} : { description: model.id }),
              keywords: model.id,
            })),
          },
        ]}
        onAction={(item) => login.pickModel(item.id)}
      />
    );
  }
  const button = (
    testId: string,
    label: string,
    onClick: () => void,
    accent: boolean | "cancel" = false,
    autoFocus = false,
  ): ReactElement => (
    <Button
      testId={testId}
      label={label}
      variant={accent === "cancel" ? "cancel" : accent ? "primary" : "secondary"}
      iconOnly={false}
      autoFocus={autoFocus}
      // The sheet's main action waits out the runtime's answer: no second press, a spinner meanwhile.
      pending={accent === true && state.busy}
      onPress={onClick}
      onFocus={() => void (inSheet.current = true)}
    />
  );
  const copyButton = (testId: string, label: string, value: string): ReactElement =>
    button(testId, label, () => (copy(value), setCopied(true)));
  const flow = provider?.flow;
  const takesKey = flow === "api-key" || flow === "cloud";
  // A key or local host lists its models once it answers; one of them is chosen after, not before.
  const listsAfter = (takesKey || flow === "keyless") && (provider?.models?.length ?? 0) > 0;
  // An address still to fill in comes first; the key is next.
  const emptySetting = named?.find((name) => name !== "confirm" && !state.settings[name]);
  const saveText = named ? text.signInButton : text.saveButton;
  const title =
    provider === undefined ? text.loginTitle : fill(text.sheetTitle, { provider: provider.label });
  return (
    <ModalSheet label={title} title={title} onClose={() => login.close()} width={text.pickerWidth}>
      <div
        className="flex flex-col overflow-y-auto"
        style={{ height: `${Math.max(6, Math.min(BODY_ROWS, rows - SHEET_CHROME))}rem` }}
      >
        {state.stage === "form" && provider !== undefined && state.confirm !== undefined && (
          <div className={`flex flex-col shrink-0 ${gap}`}>
            <span className={`${theme.typography.strong} text-ink`}>
              {fill(text.confirmTitle, { origin: state.confirm })}
            </span>
            <span className="text-warning">{text.confirmBody}</span>
            <div className={`flex flex-row ${gap}`}>
              {button("login-allow", text.confirmAllow, () => void login.allow(), true)}
              {button("login-decline", text.cancelButton, () => login.decline(), "cancel")}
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
            error={state.error}
          />
        )}
        {state.stage === "form" &&
          provider !== undefined &&
          state.confirm === undefined &&
          state.install === undefined && (
            <div className={`flex flex-col flex-1 min-h-0 ${gap}`}>
              <div className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${gap}`}>
                {named !== null
                  ? named
                      .filter((name) => name !== "confirm")
                      .map((name) => (
                        <Field
                          key={name}
                          inSheet={inSheet}
                          autoFocus={name === emptySetting}
                          testId={`login-field-${name}`}
                          label={name === "url" ? text.urlLabel : fill(text.settingLabel, { name })}
                          value={state.settings[name] ?? ""}
                          onChange={(value) => login.setSetting(name, value)}
                          onSubmit={() => void login.submit()}
                        />
                      ))
                  : provider.requires.length > 0 && (
                      <Field
                        inSheet={inSheet}
                        testId="login-field-options"
                        label={fill(text.optionsLabel, { requires: provider.requires.join(", ") })}
                        value={state.options}
                        onChange={(value) => login.setField("options", value)}
                        onSubmit={() => void login.submit()}
                      />
                    )}
                {takesKey && (
                  <Field
                    inSheet={inSheet}
                    autoFocus={emptySetting === undefined}
                    testId="login-field-key"
                    label={flow === "cloud" ? text.cloudLabel : text.keyLabel}
                    value={config.models.keyMask.repeat(state.secretLength)}
                    remount={state.secretLength}
                    onChange={(value) => login.editSecret(value)}
                    onSubmit={() => void login.submit()}
                  />
                )}
                {provider.modelAfterSignIn && (
                  <span data-testid="login-model-after" className="text-subtle">
                    {fill(text.modelAfterSignIn, { provider: provider.label })}
                  </span>
                )}
                {flow !== "agent" &&
                  !listsAfter &&
                  !provider.modelAfterSignIn &&
                  (provider.models !== undefined && provider.models.length > 0 ? (
                    <div className="flex flex-col">
                      <span className={theme.typography.footnote}>{text.modelLabel}</span>
                      <div className="flex flex-row">
                        <Button
                          testId="login-model"
                          label={
                            provider.models.find((model) => model.id === state.model)?.name ??
                            (state.model === "" ? text.modelListTitle : state.model)
                          }
                          icon="chevronDown"
                          variant="secondary"
                          iconOnly={false}
                          onPress={() => login.chooseModel(true)}
                          onFocus={() => {
                            inSheet.current = true;
                          }}
                        />
                      </div>
                    </div>
                  ) : (
                    <Field
                      inSheet={inSheet}
                      testId="login-field-model"
                      autoFocus={!takesKey}
                      label={text.modelLabel}
                      value={state.model}
                      onChange={(value) => login.setField("model", value)}
                      onSubmit={() => void login.submit()}
                    />
                  ))}
                {state.error !== undefined && <span className="text-danger">{state.error}</span>}
                {provider.secretOptional && takesKey && (
                  <span className="text-subtle">{text.keyOptionalHint}</span>
                )}
                <LoginNotes
                  notes={provider.notes ?? []}
                  storageWarning={takesKey ? state.storageWarning : undefined}
                />
              </div>
              <div className={`flex flex-row flex-wrap ${gap}`}>
                {button(
                  takesKey || flow === "keyless" ? "login-save" : "login-start",
                  takesKey || flow === "keyless" ? saveText : text.startButton,
                  () => void login.submit(),
                  true,
                )}
                {flow === "agent" &&
                  button(
                    "login-agent-update",
                    text.agentUpdateButton,
                    () => void login.updateAgent(),
                  )}
                {flow === "agent" &&
                  button(
                    "login-agent-remove",
                    text.agentRemoveButton,
                    () => void login.removeAgent(),
                  )}
                {button("login-cancel", text.cancelButton, () => void login.back(), "cancel")}
              </div>
            </div>
          )}
        {state.stage === "challenge" && challenge !== undefined && (
          <div className={`flex flex-col shrink-0 ${gap}`}>
            <span className="text-ink">
              {flow === "agent"
                ? config.models.agentInstruction
                : flow === "device-code"
                  ? text.deviceInstruction
                  : text.oauthInstruction}
            </span>
            <ReadOnlyBox
              testId="login-address"
              label={text.addressLabel}
              value={challenge.url}
              action={
                <Button
                  testId="login-copy-address"
                  label={text.copyAddress}
                  icon="copy"
                  variant="secondary"
                  iconOnly
                  onPress={() => {
                    copy(challenge.url);
                    setCopied(true);
                  }}
                />
              }
            />
            {challenge.userCode !== undefined && (
              <>
                <span className="text-subtle">{text.codeLabel}</span>
                <Capped
                  data-testid="login-user-code"
                  fill="bg-raised"
                  radius="rounded-card"
                  pad="px-2"
                  capPad="px-1"
                  frame="self-start"
                  className={`${theme.typography.title} ${theme.typography.strong} text-accent`}
                >
                  {challenge.userCode}
                </Capped>
                {copyButton("login-copy-code", text.copyCode, challenge.userCode)}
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
                  testId="login-field-code"
                  label={text.pasteLabel}
                  placeholder={text.pastePlaceholder}
                  value={state.code}
                  onChange={(value) => login.setField("code", value)}
                  onSubmit={() => void login.finish()}
                />
              </>
            )}
            <div className={`flex flex-row ${gap}`}>
              {flow !== "device-code" &&
                flow !== "agent" &&
                button("login-finish", text.finishButton, () => void login.finish(), true)}
              {button("login-cancel", text.cancelButton, () => void login.back(), "cancel")}
            </div>
          </div>
        )}
        {state.stage === "done" && state.message !== undefined && (
          <LoginDone login={login} message={state.message} />
        )}
        {state.busy && flow !== "device-code" && flow !== "agent" && (
          <span className="text-subtle">
            {state.stage === "form" && takesKey
              ? fill(text.checkingKey, { provider: provider?.label ?? "" })
              : text.working}
          </span>
        )}
        {state.error !== undefined && state.stage !== "form" && (
          <span className="text-danger">{state.error}</span>
        )}
      </div>
    </ModalSheet>
  );
}
