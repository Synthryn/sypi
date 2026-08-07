#!/usr/bin/env node

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { AuthPrompt, OAuthCredential, Provider } from "./index.ts";
import { builtinProviders } from "./providers/all.ts";

/**
 * Product state root: SYPI_CODING_AGENT_DIR when set, else `~/.sypi`.
 * Mirrors the coding-agent state root; auth.json never lands in the CWD.
 */
function authFilePath(): string {
  const envDir = process.env.SYPI_CODING_AGENT_DIR;
  let stateRoot = envDir && envDir.trim().length > 0 ? envDir.trim() : join(homedir(), ".sypi");
  if (stateRoot === "~") {
    stateRoot = homedir();
  } else if (stateRoot.startsWith("~/")) {
    stateRoot = join(homedir(), stateRoot.slice(2));
  }
  return join(stateRoot, "auth.json");
}

const PROVIDERS = builtinProviders().filter(
  (provider): provider is Provider & { auth: { oauth: NonNullable<Provider["auth"]["oauth"]> } } =>
    provider.auth.oauth !== undefined,
);

function prompt(rl: ReturnType<typeof createInterface>, question: string): Promise<string> {
  return new Promise((resolve) => rl.question(question, resolve));
}

function loadAuth(): Record<string, OAuthCredential> {
  const authFile = authFilePath();
  if (!existsSync(authFile)) return {};
  try {
    return JSON.parse(readFileSync(authFile, "utf-8")) as Record<string, OAuthCredential>;
  } catch {
    return {};
  }
}

function saveAuth(auth: Record<string, OAuthCredential>): void {
  const authFile = authFilePath();
  // The mode argument only applies when the file is created, so chmod every
  // write: this holds real OAuth tokens and must never widen to the umask.
  mkdirSync(dirname(authFile), { recursive: true });
  writeFileSync(authFile, JSON.stringify(auth, null, 2), { encoding: "utf-8", mode: 0o600 });
  chmodSync(authFile, 0o600);
}

async function answerPrompt(
  rl: ReturnType<typeof createInterface>,
  authPrompt: AuthPrompt,
): Promise<string> {
  if (authPrompt.type === "select") {
    process.stdout.write(`\n${authPrompt.message}\n`);
    for (let index = 0; index < authPrompt.options.length; index++) {
      process.stdout.write(`  ${index + 1}. ${authPrompt.options[index].label}\n`);
    }
    const choice =
      Number.parseInt(await prompt(rl, `enter number (1-${authPrompt.options.length}): `), 10) - 1;
    const selected = authPrompt.options[choice];
    if (!selected) throw new Error("Invalid selection");
    return selected.id;
  }
  return prompt(
    rl,
    `${authPrompt.message}${authPrompt.placeholder ? ` (${authPrompt.placeholder})` : ""}: `,
  );
}

async function login(providerId: string): Promise<void> {
  const provider = PROVIDERS.find((entry) => entry.id === providerId);
  if (!provider) throw new Error(`Unknown provider: ${providerId}`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const credential = await provider.auth.oauth.login({
      prompt: (authPrompt) => answerPrompt(rl, authPrompt),
      notify: (event) => {
        switch (event.type) {
          case "auth_url":
            process.stdout.write(`\nopen this URL in your browser:\n${event.url}\n`);
            if (event.instructions) process.stdout.write(`${event.instructions}\n`);
            break;
          case "device_code":
            process.stdout.write(`\nopen this URL in your browser:\n${event.verificationUri}\n`);
            process.stdout.write(`enter code: ${event.userCode}\n`);
            break;
          case "info":
          case "progress":
            process.stdout.write(`${event.message}\n`);
            break;
        }
      },
    });
    const auth = loadAuth();
    auth[providerId] = credential;
    saveAuth(auth);
    process.stdout.write(`\ncredentials saved to ${authFilePath()}\n`);
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];
  if (!command || command === "help" || command === "--help" || command === "-h") {
    const providerList = PROVIDERS.map(
      (provider) => `  ${provider.id.padEnd(20)} ${provider.name}`,
    ).join("\n");
    process.stdout.write(
      `usage: npx @synthryn/sypi-ai <command> [provider]\n\ncommands:\n  login [provider]  log in to an OAuth provider\n  list              list available providers\n\nproviders:\n${providerList}\n`,
    );
    return;
  }
  if (command === "list") {
    for (const provider of PROVIDERS)
      process.stdout.write(`${provider.id.padEnd(20)} ${provider.name}\n`);
    return;
  }
  if (command === "login") {
    let providerId = args[1];
    if (!providerId) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        for (let index = 0; index < PROVIDERS.length; index++) {
          process.stdout.write(`  ${index + 1}. ${PROVIDERS[index].name}\n`);
        }
        const index =
          Number.parseInt(await prompt(rl, `enter number (1-${PROVIDERS.length}): `), 10) - 1;
        providerId = PROVIDERS[index]?.id;
      } finally {
        rl.close();
      }
    }
    if (!providerId || !PROVIDERS.some((provider) => provider.id === providerId)) {
      throw new Error(`Unknown provider: ${providerId ?? ""}`);
    }
    await login(providerId);
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
