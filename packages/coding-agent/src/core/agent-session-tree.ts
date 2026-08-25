import type { Agent } from "@synthryn/sypi-agent-core";
import { contentText } from "@synthryn/sypi-ai";
import { type Api, type Model, type RetryCallbacks, type Usage } from "@synthryn/sypi-ai/compat";
import { collectEntriesForBranchSummary, generateBranchSummary } from "./compaction/index.ts";
import type {
  ExtensionRunner,
  SessionBeforeTreeResult,
  TreePreparation,
} from "./extensions/index.ts";
import type { BranchSummaryEntry, SessionManager } from "./session-manager.ts";
import type { SettingsManager } from "./settings-manager.ts";

interface AgentSessionTreeRequestAuth {
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

interface AgentSessionTreeHost {
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  currentModel(): Model<Api> | undefined;
  extensionRunner(): ExtensionRunner;
  isStreaming(): boolean;
  getSummarizationRequestAuth(model: Model<Api>): Promise<AgentSessionTreeRequestAuth>;
  summarizationRetryCallbacks(source: { source: "branchSummary" }): RetryCallbacks;
}

interface NavigateTreeOptions {
  summarize?: boolean;
  customInstructions?: string;
  replaceInstructions?: boolean;
  label?: string;
}

interface NavigateTreeResult {
  editorText?: string;
  cancelled: boolean;
  aborted?: boolean;
  summaryEntry?: BranchSummaryEntry;
}

/** Owns in-file tree navigation and its branch-summary lifecycle. */
export class AgentSessionTreeController {
  private readonly host: AgentSessionTreeHost;
  private branchSummaryAbortController: AbortController | undefined = undefined;

  constructor(host: AgentSessionTreeHost) {
    this.host = host;
  }

  get isActive(): boolean {
    return this.branchSummaryAbortController !== undefined;
  }

  abortBranchSummary(): void {
    this.branchSummaryAbortController?.abort();
  }

  async navigateTree(
    targetId: string,
    options: NavigateTreeOptions = {},
    allowActive = false,
  ): Promise<NavigateTreeResult> {
    if (this.host.isStreaming() && !allowActive) {
      throw new Error(
        "Wait for the current response to finish before navigating the session tree.",
      );
    }

    const oldLeafId = this.host.sessionManager.getLeafId();
    if (targetId === oldLeafId) {
      return { cancelled: false };
    }

    if (options.summarize && !this.host.currentModel()) {
      throw new Error("No model available for summarization");
    }

    const targetEntry = this.host.sessionManager.getEntry(targetId);
    if (!targetEntry) {
      throw new Error(`Entry ${targetId} not found`);
    }

    const { entries: entriesToSummarize, commonAncestorId } = collectEntriesForBranchSummary(
      this.host.sessionManager,
      oldLeafId,
      targetId,
    );

    let customInstructions = options.customInstructions;
    let replaceInstructions = options.replaceInstructions;
    let label = options.label;

    const preparation: TreePreparation = {
      targetId,
      oldLeafId,
      commonAncestorId,
      entriesToSummarize,
      userWantsSummary: options.summarize ?? false,
      ...(customInstructions === undefined ? {} : { customInstructions }),
      ...(replaceInstructions === undefined ? {} : { replaceInstructions }),
      ...(label === undefined ? {} : { label }),
    };

    this.branchSummaryAbortController = new AbortController();

    try {
      let extensionSummary: { summary: string; details?: unknown; usage?: Usage } | undefined;
      let fromExtension = false;

      if (this.host.extensionRunner().hasHandlers("session_before_tree")) {
        const result = (await this.host.extensionRunner().emit({
          type: "session_before_tree",
          preparation,
          signal: this.branchSummaryAbortController.signal,
        })) as SessionBeforeTreeResult | undefined;

        if (result?.cancel) {
          return { cancelled: true };
        }

        if (result?.summary && options.summarize) {
          extensionSummary = result.summary;
          fromExtension = true;
        }

        if (result?.customInstructions !== undefined) {
          customInstructions = result.customInstructions;
        }
        if (result?.replaceInstructions !== undefined) {
          replaceInstructions = result.replaceInstructions;
        }
        if (result?.label !== undefined) {
          label = result.label;
        }
      }

      let summaryText: string | undefined;
      let summaryDetails: unknown;
      let summaryUsage: Usage | undefined;
      if (options.summarize && entriesToSummarize.length > 0 && !extensionSummary) {
        const model = this.host.currentModel();
        if (model === undefined) {
          throw new Error("No model available for summarization");
        }
        const { apiKey, headers, env } = await this.host.getSummarizationRequestAuth(model);
        const branchSummarySettings = this.host.settingsManager.getBranchSummarySettings();
        const result = await generateBranchSummary(entriesToSummarize, {
          model,
          ...(apiKey === undefined ? {} : { apiKey }),
          ...(headers === undefined ? {} : { headers }),
          ...(env === undefined ? {} : { env }),
          signal: this.branchSummaryAbortController.signal,
          ...(customInstructions === undefined ? {} : { customInstructions }),
          ...(replaceInstructions === undefined ? {} : { replaceInstructions }),
          reserveTokens: branchSummarySettings.reserveTokens,
          streamFn: this.host.agent.streamFunction,
          retry: this.host.settingsManager.getRetrySettings(),
          callbacks: this.host.summarizationRetryCallbacks({ source: "branchSummary" }),
        });
        if (result.aborted) {
          return { cancelled: true, aborted: true };
        }
        if (result.error) {
          throw new Error(result.error);
        }
        summaryText = result.summary;
        summaryUsage = result.usage;
        summaryDetails = {
          readFiles: result.readFiles || [],
          modifiedFiles: result.modifiedFiles || [],
        };
      } else if (extensionSummary) {
        summaryText = extensionSummary.summary;
        summaryDetails = extensionSummary.details;
        summaryUsage = extensionSummary.usage;
      }

      let newLeafId: string | null;
      let editorText: string | undefined;

      if (targetEntry.type === "message" && targetEntry.message.role === "user") {
        newLeafId = targetEntry.parentId;
        editorText = contentText(targetEntry.message.content, "");
      } else if (targetEntry.type === "custom_message") {
        newLeafId = targetEntry.parentId;
        editorText = contentText(targetEntry.content, "");
      } else {
        newLeafId = targetId;
      }

      let summaryEntry: BranchSummaryEntry | undefined;
      if (summaryText) {
        const summaryId = this.host.sessionManager.branchWithSummary(
          newLeafId,
          summaryText,
          summaryDetails,
          fromExtension,
          summaryUsage,
        );
        summaryEntry = this.host.sessionManager.getEntry(summaryId) as BranchSummaryEntry;

        if (label) {
          this.host.sessionManager.appendLabelChange(summaryId, label);
        }
      } else if (newLeafId === null) {
        this.host.sessionManager.resetLeaf();
      } else {
        this.host.sessionManager.branch(newLeafId);
      }

      if (label && !summaryText) {
        this.host.sessionManager.appendLabelChange(targetId, label);
      }

      const sessionContext = this.host.sessionManager.buildSessionContext();
      this.host.agent.state.messages = sessionContext.messages;

      await this.host.extensionRunner().emit({
        type: "session_tree",
        newLeafId: this.host.sessionManager.getLeafId(),
        oldLeafId,
        ...(summaryEntry === undefined ? {} : { summaryEntry }),
        ...(summaryText ? { fromExtension } : {}),
      });

      return {
        cancelled: false,
        ...(editorText === undefined ? {} : { editorText }),
        ...(summaryEntry === undefined ? {} : { summaryEntry }),
      };
    } finally {
      this.branchSummaryAbortController = undefined;
    }
  }

  getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
    const result: Array<{ entryId: string; text: string }> = [];

    for (const entry of this.host.sessionManager.getEntries()) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const text = contentText(entry.message.content, "");
      if (text) {
        result.push({ entryId: entry.id, text });
      }
    }

    return result;
  }
}
