import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { ImageContent } from "@synthryn/sypi-ai/compat";
import type { ExecOptions, ExecResult } from "../../core/exec.ts";
import type { ClipboardImage } from "../../utils/clipboard-image.ts";
import type { StartupDiagnostic } from "./components/startup-diagnostics-inbox.ts";
import type {
  ComposerContextKind,
  ComposerContextResolver,
  ResolvedComposerContext,
} from "./composer-context.ts";

export interface ComposerContextRuntimeOptions {
  readonly cwd: () => string;
  readonly diagnostics: () => readonly StartupDiagnostic[];
  readonly messages: () => readonly AgentMessage[];
  readonly exec: (
    command: string,
    args: string[],
    cwd: string,
    options?: ExecOptions,
  ) => Promise<ExecResult>;
  readonly readClipboardText: () => Promise<string | null>;
  readonly readClipboardImage: () => Promise<ClipboardImage | null>;
}

async function resolveDiff(
  options: ComposerContextRuntimeOptions,
): Promise<ResolvedComposerContext> {
  const cwd = options.cwd();
  const status = await options.exec("git", ["status", "--short"], cwd, { timeout: 5_000 });
  if (status.code !== 0) {
    throw new Error(status.stderr.trim() || "git could not read the working tree");
  }
  const [staged, unstaged] = await Promise.all([
    options.exec("git", ["diff", "--no-ext-diff", "--cached", "--"], cwd, {
      timeout: 10_000,
    }),
    options.exec("git", ["diff", "--no-ext-diff", "--"], cwd, { timeout: 10_000 }),
  ]);
  const failed = [staged, unstaged].find((result) => result.code !== 0);
  if (failed !== undefined) {
    throw new Error(failed.stderr.trim() || "git could not read the working-tree diff");
  }
  const sections = [
    status.stdout.trim() === "" ? "" : `status:\n${status.stdout.trimEnd()}`,
    staged.stdout.trim() === "" ? "" : `staged diff:\n${staged.stdout.trimEnd()}`,
    unstaged.stdout.trim() === "" ? "" : `working-tree diff:\n${unstaged.stdout.trimEnd()}`,
  ].filter((section) => section !== "");
  return { text: sections.join("\n\n") || "working tree is clean" };
}

async function resolveClipboard(
  options: ComposerContextRuntimeOptions,
): Promise<ResolvedComposerContext> {
  const [textResult, imageResult] = await Promise.allSettled([
    options.readClipboardText(),
    options.readClipboardImage(),
  ]);
  const text = textResult.status === "fulfilled" ? textResult.value : null;
  const image = imageResult.status === "fulfilled" ? imageResult.value : null;
  if (!text && image === null) {
    const failure = [textResult, imageResult].find((result) => result.status === "rejected");
    if (failure?.status === "rejected") {
      throw failure.reason instanceof Error
        ? failure.reason
        : new Error(`clipboard read failed: ${String(failure.reason)}`);
    }
    throw new Error("clipboard has no readable text or image");
  }
  const images: ImageContent[] =
    image === null
      ? []
      : [
          {
            type: "image",
            data: Buffer.from(image.bytes).toString("base64"),
            mimeType: image.mimeType,
          },
        ];
  return {
    text: text || "clipboard image attached",
    ...(images.length === 0 ? {} : { images }),
  };
}

function resolveLastOutput(messages: readonly AgentMessage[]): ResolvedComposerContext {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "bashExecution") {
      return { text: `$ ${message.command}\n${message.output || "(no output)"}` };
    }
    if (message?.role === "toolResult") {
      const text = message.content
        .filter((content) => content.type === "text")
        .map((content) => content.text)
        .join("\n");
      const images = message.content.filter((content) => content.type === "image");
      return {
        text: `${message.toolName}:\n${text || (images.length > 0 ? "image output attached" : "(no output)")}`,
        ...(images.length === 0 ? {} : { images }),
      };
    }
  }
  throw new Error("there is no shell or tool output in this session");
}

async function resolveSymbol(
  options: ComposerContextRuntimeOptions,
  argument: string | undefined,
): Promise<ResolvedComposerContext> {
  if (argument === undefined || argument.trim() === "") {
    throw new Error("add a symbol name after @symbol:");
  }
  const result = await options.exec("codegraph", ["explore", argument], options.cwd(), {
    timeout: 10_000,
  });
  if (result.code !== 0) {
    throw new Error(
      result.stderr.trim() || "CodeGraph is unavailable or this workspace is not indexed",
    );
  }
  return { text: result.stdout.trim() || `no indexed result for ${argument}` };
}

function resolveDiagnostics(diagnostics: readonly StartupDiagnostic[]): ResolvedComposerContext {
  return {
    text:
      diagnostics.length === 0
        ? "no active startup diagnostics"
        : diagnostics
            .map(
              (diagnostic) =>
                `[${diagnostic.severity}] ${diagnostic.summary}\n${diagnostic.detail}`,
            )
            .join("\n\n"),
  };
}

async function resolveContext(
  options: ComposerContextRuntimeOptions,
  kind: ComposerContextKind,
  argument: string | undefined,
): Promise<ResolvedComposerContext> {
  switch (kind) {
    case "diff":
      return resolveDiff(options);
    case "diagnostics":
      return resolveDiagnostics(options.diagnostics());
    case "clipboard":
      return resolveClipboard(options);
    case "last-output":
      return resolveLastOutput(options.messages());
    case "symbol":
      return resolveSymbol(options, argument);
  }
}

/** Injected runtime boundary for virtual composer contexts. */
export function createComposerContextResolver(
  options: ComposerContextRuntimeOptions,
): ComposerContextResolver {
  return { resolve: (kind, argument) => resolveContext(options, kind, argument) };
}
