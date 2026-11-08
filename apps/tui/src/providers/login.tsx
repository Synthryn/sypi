/** @jsxImportSource @sytui/react */
import { Button, Input, RichText, SecretInput, Stack } from "@sytui/react";
import { TextInputController } from "sytui/ui";
import type { ReactNode } from "react";
import type { UIActionContext } from "sytui";
import type {
  ProviderAuthRequest,
  ProviderAuthResult,
} from "../../../../packages/protocol/src/provider-auth-contract.ts";
import { allocateNodeId } from "../presentation/node-id.ts";

export interface ProviderLoginView {
  controllers: Record<string, TextInputController>;
  actions: Record<string, (context?: UIActionContext) => Promise<void>>;
  open(): Promise<void>;
  close(): void;
  isOpen(): boolean;
  render(columns: number): ReactNode;
  dispose(): void;
}
/** The authenticated runtime owns token exchange; this view only holds transient input. */
export function createProviderLogin(options: {
  request(request: ProviderAuthRequest): Promise<ProviderAuthResult>;
  context(): string | undefined;
  refresh(): void;
  changed(): Promise<void>;
}): ProviderLoginView {
  const provider = new TextInputController({ value: "responses", maxLength: 256 });
  const account = new TextInputController({ value: "default", maxLength: 256 });
  const model = new TextInputController({ maxLength: 256 });
  const settings = new TextInputController({ maxLength: 16_384 });
  const secret = new TextInputController({ maxLength: 16_384 });
  const url = new TextInputController({ maxLength: 8192 });
  const controllers = {
    authProvider: provider,
    authAccount: account,
    authModel: model,
    authSettings: settings,
    authSecret: secret,
    authUrl: url,
  };
  let open = false;
  let owner: string | undefined;
  let disposed = false;
  let busy = false;
  let mode: "choices" | "api-key" | "anthropic" | "openai-codex" = "choices";
  let status = "";
  let result: ProviderAuthResult = { accounts: [], providers: [] };
  let challenge: ProviderAuthResult["challenge"];
  const nodes = new Map<string, () => Promise<void>>();
  const ids = new Map<string, string>();
  const current = () => !disposed && open && owner !== undefined && options.context() === owner;
  async function request(input: ProviderAuthRequest) {
    const response = await options.request(input);
    if (!current()) {
      if (response.challenge)
        await options.request({ action: "cancel", loginId: response.challenge.loginId });
      return;
    }
    result = response;
    if (response.challenge) {
      challenge = response.challenge;
      url.setValue(challenge.url);
    }
  }
  function close() {
    open = false;
    owner = undefined;
    secret.setValue("");
    url.setValue("");
    if (challenge)
      void options.request({ action: "cancel", loginId: challenge.loginId }).catch(() => undefined);
    challenge = undefined;
    nodes.clear();
    ids.clear();
    options.refresh();
  }
  async function choose(next: typeof mode) {
    mode = next;
    status =
      next === "api-key"
        ? "API billing · enter a key for the explicitly selected provider"
        : "Subscription billing · no API-key fallback";
  }
  return {
    controllers,
    actions: {
      "provider.login.activate": async (context) => {
        if (
          !context ||
          context.commandId !== "provider.login.activate" ||
          !["keyboard", "pointer"].includes(context.inputRoute) ||
          !current() ||
          busy
        )
          return;
        const operation = nodes.get(context.nodeId);
        if (!operation) return;
        busy = true;
        options.refresh();
        try {
          await operation();
        } catch {
          if (current()) status = "Login request failed · check input and retry · details withheld";
        } finally {
          busy = false;
          if (current()) options.refresh();
        }
      },
    },
    async open() {
      owner = options.context();
      if (!owner || disposed) return;
      open = true;
      mode = "choices";
      status = "Credentials are stored in a private 0600 JSON file, not a keychain.";
      options.refresh();
      try {
        await request({ action: "list" });
      } catch {
        if (current()) status = "Cannot read provider accounts";
      }
      options.refresh();
    },
    close,
    isOpen() {
      if (open && !current()) close();
      return open;
    },
    render(columns) {
      nodes.clear();
      const row = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
      const paragraph = (text: string) => (
        <RichText columns={columns} wrap gap={0} blocks={[{ kind: "paragraph", text }]} />
      );
      const button = (label: string, operation: () => Promise<void>) => {
        let id = ids.get(label);
        if (!id) {
          id = allocateNodeId();
          ids.set(label, id);
        }
        nodes.set(id, operation);
        return (
          <Button
            key={id}
            id={id}
            label={label}
            commandId="provider.login.activate"
            disabled={busy}
            style={row}
          />
        );
      };
      const input = {
        provider: mode === "api-key" ? provider.snapshot.value : mode,
        accountId: account.snapshot.value,
        model: model.snapshot.value,
        optionsJson: settings.snapshot.value,
      };
      return (
        <Stack direction="column" gap={0}>
          {paragraph("Provider login")}
          {paragraph(status)}
          {result.storage?.warning ? paragraph(`Warning: ${result.storage.warning}`) : null}
          {result.storage && !result.storage.warning
            ? paragraph(`Secrets stored in ${result.storage.kind}`)
            : null}
          {mode === "choices" ? (
            <>
              {button("Claude subscription", () => choose("anthropic"))}
              {button("ChatGPT", () => choose("openai-codex"))}
              {button("API key", () => choose("api-key"))}
              {button("Other providers", async () => {
                await choose("api-key");
                status = `API-key providers: ${result.providers.join(", ")}. Copilot and Gemini CLI OAuth are not implemented.`;
              })}
              {result.accounts.map((entry) => (
                <Stack key={entry.id} direction="column" gap={0}>
                  {paragraph(
                    `${entry.provider} · ${entry.accountId} · ${entry.model} · ${entry.billing}`,
                  )}
                  {button(`Logout ${entry.provider} / ${entry.accountId}`, async () => {
                    await request({ action: "logout", credentialId: entry.id });
                    await options.changed();
                    status = "Logged out · saved profile reference remains unavailable";
                  })}
                </Stack>
              ))}
            </>
          ) : (
            <>
              {!challenge ? (
                <>
                  {mode === "api-key" ? (
                    <Input label="Provider ID" controller={provider} disabled={busy} style={row} />
                  ) : null}
                  <Input label="Account label" controller={account} disabled={busy} style={row} />
                  <Input label="Model ID" controller={model} disabled={busy} style={row} />
                  <Input
                    label="Provider options JSON (optional; existing provider namespace)"
                    controller={settings}
                    disabled={busy}
                    style={row}
                  />
                  {mode === "api-key"
                    ? paragraph(
                        "bedrock-converse, generate-content and azure-responses also accept cloud credential JSON (AWS keys, Vertex service account, Entra client, or a source such as environment).",
                      )
                    : null}
                  {mode === "api-key" ? (
                    <SecretInput
                      label="API key"
                      controller={secret}
                      disabled={busy}
                      columns={columns}
                      style={row}
                    />
                  ) : null}
                  {button(mode === "api-key" ? "Save API key" : "Begin browser login", async () => {
                    if (mode === "api-key") {
                      try {
                        await request({
                          action: "api-key",
                          account: input,
                          apiKey: secret.snapshot.value,
                        });
                      } finally {
                        secret.setValue("");
                      }
                      await options.changed();
                      mode = "choices";
                      status =
                        "API billing · key saved. Go Back, select the new account row, then press 'Use and save as active model'.";
                    } else {
                      await request({ action: "begin", account: input });
                      status = challenge?.callbackListening
                        ? `Open the URL · callback listening at ${new URL(challenge.url).searchParams.get("redirect_uri")} · then Finish login`
                        : "Open the URL · paste the complete code#state or callback URL";
                    }
                  })}
                </>
              ) : (
                <>
                  {paragraph(challenge.url)}
                  {paragraph(
                    "Select the URL above and use your terminal's Copy command. No browser is opened automatically.",
                  )}
                  <Input label="Login URL (selectable)" controller={url} style={row} />
                  <SecretInput
                    label="Paste code#state or callback URL (optional after callback)"
                    controller={secret}
                    disabled={busy}
                    columns={columns}
                    style={row}
                  />
                  {button("Finish login", async () => {
                    const id = challenge?.loginId;
                    if (!id) return;
                    try {
                      await request({ action: "finish", loginId: id, code: secret.snapshot.value });
                    } finally {
                      secret.setValue("");
                    }
                    challenge = undefined;
                    url.setValue("");
                    await options.changed();
                    mode = "choices";
                    status =
                      "Subscription login saved. Go Back, select its account row, then press 'Use and save as active model'.";
                  })}
                </>
              )}
            </>
          )}
          {button("Back to model destinations", async () => close())}
        </Stack>
      );
    },
    dispose() {
      close();
      disposed = true;
      for (const controller of Object.values(controllers)) controller.dispose();
    },
  };
}
