import type { HostChildWork } from "../../../../../protocol/src/child-work-contract.ts";
import { configureBasePrompt } from "../../../context/system-sections.ts";
import { tuningJobLimits } from "../../../tuning.ts";
import { setListedSkillFolders } from "../../../skills/skill-list.ts";
import { WorktreeError } from "../../../sessions/child-worktree.ts";
import { resolveFallbacks } from "../../../profiles/child-work.ts";
import { catalogSettings, catalogValues, withValues } from "../../../addresses/setting-catalog.ts";
import {
  DEFAULT_TOOL_DEADLINES,
  parseToolDeadlinePolicy,
} from "../../../plugins/tool-deadlines.ts";
import { parseRequestTuning } from "../../../../../protocol/src/model-controls.ts";
import { isRecord } from "../../../../../protocol/src/value-guards.ts";
import { join } from "node:path";
import { MODEL_SOURCES, type ModelSource } from "../../../providers/_catalogs/types.ts";
import { parseChildWorkPolicy } from "../child-work-policy.ts";
import {
  DEFAULT_CHILD_DELEGATION,
  HELPER_SESSIONS_KEPT,
  parseChildDelegation,
  parseHelperModels,
} from "../child-delegation-policy.ts";
import { setDelegationStrength, setDirectorMode } from "../../../plugins/delegation-note.ts";
import { parseTransportPolicy } from "../transport-policy.ts";
import { type EditFormatPolicy, parseEditFormatPolicy } from "../../../tools/edit-formats/index.ts";
import {
  objectParams,
  rpcError,
  response,
  objectParamsWithOptional,
  exactKeys,
} from "../rpc-frames.ts";
import { SESSION_SEARCH_BUDGET_RANGE } from "../../../storage/session-search.ts";
import { closeAllKeepalives } from "../../../providers/anthropic/cache-keepalive.ts";
import { closeAllWarmers } from "../../../providers/anthropic/cache-warmer.ts";
import { prewarmSession } from "../prewarm.ts";
import { approvalWaitMinutes, stopWorkOf, workState } from "../run-window.ts";
import { leftPrivateSessions } from "../session-home.ts";
import type { RuntimeContext } from "../context.ts";
import { hiddenFrom, knownTo } from "../private-work.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

const inRange = (value: unknown, min: number, max: number): boolean =>
  value === undefined ||
  (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max);

let appliedBasePrompt: string | undefined;

/** Merged per session, so one client's approvals never replace another's; an empty list clears one. */
function approveHelpers(
  ctx: RuntimeContext,
  approved: Exclude<ReturnType<typeof parseHelperModels>, "invalid">,
): void {
  for (const [sessionId, models] of approved ?? []) {
    ctx.helperModels.delete(sessionId);
    if (models.length > 0) ctx.helperModels.set(sessionId, models);
    if (ctx.helperModels.size > HELPER_SESSIONS_KEPT)
      ctx.helperModels.delete(ctx.helperModels.keys().next().value as string);
  }
}

/** Whether sessions first used by this connection stay out of session searches. */
function setPrivate(ctx: RuntimeContext, connectionId: string, on: boolean): void {
  const { privateConnections } = ctx.runTools.addresses;
  if (on) privateConnections.add(connectionId);
  else privateConnections.delete(connectionId);
}

export async function handleRuntimeRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call } = rpcRequest;
  const {
    activeTurns,
    queue,
    quitSettings,
    pendingApprovalIds,
    worktreeLeftovers,
    childWorktrees,
    controllingUsers,
    clearDetachTimer,
    detachSettings,
    stopAllWork,
    accounts,
    usage,
    managedPlugins,
    options,
    updateIdle,
    runTools,
    redactor,
  } = ctx;
  const atWork = (known: (sessionId: string) => boolean) =>
    [...activeTurns.values()].some((turn) => known(turn.identity.sessionId)) ||
    [...queue.values()].some(
      ({ receipt }) => receipt.state === "queued" && known(receipt.scope.identity.sessionId),
    );
  switch (call.method) {
    case "client.runtime.quitState": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, {
        active: atWork(knownTo(ctx, rpcRequest.connectionId)),
        choice: quitSettings.read(),
        // Minutes a run waiting on an approval outlives the client (0: for ever); null when none waits.
        approvalWaitMinutes: [...activeTurns.values()].some(
          (turn) =>
            pendingApprovalIds(turn).length > 0 &&
            knownTo(ctx, rpcRequest.connectionId)(turn.identity.sessionId),
        )
          ? approvalWaitMinutes(ctx)
          : null,
      });
    }
    case "client.runtime.quitChoice.set": {
      const params = objectParams(call.params, ["choice"]);
      const choice = params?.["choice"];
      if (choice !== null && choice !== "continue" && choice !== "stop")
        return rpcError(call, -32602, "invalid quit choice");
      quitSettings.write(choice);
      return response(call, { choice });
    }
    case "client.worktrees.leftovers": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      await ctx.sweepsSettled();
      return response(call, {
        leftovers: [...worktreeLeftovers.values()]
          .filter(({ id }) => !hiddenFrom(ctx, rpcRequest.connectionId, id)) // the id of its run
          .map(({ id, branch, files, stat }) => ({ id, branch, files, stat })),
      });
    }
    case "client.worktrees.settle": {
      const params = objectParams(call.params, ["id", "action"]);
      const leftover =
        typeof params?.["id"] === "string" ? worktreeLeftovers.get(params["id"]) : undefined;
      const action = params?.["action"];
      if (!leftover || (action !== "apply" && action !== "discard"))
        return rpcError(call, -32602, "unknown leftover worktree or action");
      const tree = { ...leftover, root: leftover.path };
      try {
        if (action === "apply") await childWorktrees.apply(tree, leftover.base);
        await childWorktrees.remove(tree);
      } catch (error) {
        if (error instanceof WorktreeError) return rpcError(call, -32009, error.message);
        throw error;
      }
      worktreeLeftovers.delete(leftover.id);
      return response(call, { status: action === "apply" ? "applied" : "discarded" });
    }
    case "client.runtime.retire": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      const busy = atWork(knownTo(ctx, rpcRequest.connectionId))
        ? "a run is active or queued"
        : controllingUsers.size > 1
          ? "another client is attached to this runtime"
          : atWork(() => true)
            ? "this runtime cannot close yet"
            : undefined;
      if (busy !== undefined) return response(call, { status: "busy", reason: busy });
      ctx.retiring = true;
      return response(call, { status: "retiring" });
    }
    case "client.runtime.quit": {
      const params = objectParams(call.params, ["behavior"]);
      const behavior = params?.["behavior"];
      if (behavior !== "continue" && behavior !== "stop")
        return rpcError(call, -32602, "invalid quit behavior");
      clearDetachTimer();
      detachSettings.behavior = behavior;
      if (behavior === "stop") await stopAllWork();
      return response(call, { status: behavior === "stop" ? "stopped" : "continuing" });
    }
    case "client.window.work": {
      const clientId = ctx.clientInstances.get(rpcRequest.connectionId);
      if (!objectParams(call.params, []) || clientId === undefined)
        return rpcError(call, -32602, "invalid parameters");
      return response(call, workState(ctx, clientId));
    }
    case "client.window.stop": {
      const clientId = ctx.clientInstances.get(rpcRequest.connectionId);
      if (!objectParams(call.params, []) || clientId === undefined)
        return rpcError(call, -32602, "invalid parameters");
      if (!(await stopWorkOf(ctx, clientId)))
        return rpcError(call, -32009, "your turn is just starting or ending; quit again");
      return response(call, { status: "stopped" });
    }
    case "client.window.private.left": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, { count: await leftPrivateSessions(ctx, rpcRequest.connectionId) });
    }
    case "client.window.policy.set": {
      const params = objectParamsWithOptional(
        structuredClone(call.params),
        ["privateSessions"],
        ["helperModels"],
      );
      const helperModels = parseHelperModels(params?.["helperModels"]);
      const privateSessions = params?.["privateSessions"];
      if (typeof privateSessions !== "boolean" || helperModels === "invalid")
        return rpcError(call, -32602, "invalid window policy");
      setPrivate(ctx, rpcRequest.connectionId, privateSessions);
      approveHelpers(ctx, helperModels);
      return response(call, {});
    }
    case "client.runtime.policy.set": {
      // Parsed strings can be slices of the request text, and this policy is kept: one kept slice
      // would hold the whole frame (1.2 MB with 40 plugins). The clone's strings are its own.
      const params = objectParamsWithOptional(
        structuredClone(call.params),
        ["resumeJitterSeconds", "redaction"],
        [
          "childFallbacks",
          "unstatedBackoffSeconds",
          "usageRefreshSeconds",
          "editFormats",
          "ask",
          "approvals",
          "plugins",
          "childParallel",
          "childWork",
          "childDelegation",
          "helperModels",
          "addresses",
          "providerRetry",
          "providerMaxInFlight",
          "providerResponsesWebsockets",
          "providerMuseCodeStore",
          "providerMaxInFlightBy",
          "providerStall",
          "mcpBudget",
          "mcpClient",
          "liveTuning",
          "modelRequest",
          "modelFallback",
          "disabledProviders",
          "modelSources",
          "customProviders",
          "offline",
        ],
      );
      const offline = params?.["offline"];
      if (offline !== undefined && typeof offline !== "boolean")
        return rpcError(call, -32602, "invalid offline setting");
      const backoff = params?.["unstatedBackoffSeconds"];
      const rules = params?.["redaction"];
      const seconds = params?.["resumeJitterSeconds"];
      const refresh = params?.["usageRefreshSeconds"];
      if (
        refresh !== undefined &&
        (typeof refresh !== "number" ||
          !Number.isInteger(refresh) ||
          refresh < 0 ||
          refresh > 86_400)
      )
        return rpcError(call, -32602, "invalid usage refresh interval");
      let fallbacks: HostChildWork["fallbacks"];
      try {
        fallbacks = resolveFallbacks(params?.["childFallbacks"]);
      } catch {
        return rpcError(call, -32602, "invalid child fallbacks");
      }
      let formats: EditFormatPolicy | undefined;
      try {
        formats = parseEditFormatPolicy(params?.["editFormats"]);
      } catch {
        return rpcError(call, -32602, "invalid edit formats");
      }
      const ask = params?.["ask"];
      if (
        ask !== undefined &&
        (!isRecord(ask) ||
          !exactKeys(ask, [
            "enabled",
            "timeoutSeconds",
            "maxTimeoutSeconds",
            "unattendedMinutes",
          ]) ||
          typeof ask["enabled"] !== "boolean" ||
          typeof ask["timeoutSeconds"] !== "number" ||
          !Number.isInteger(ask["timeoutSeconds"]) ||
          ask["timeoutSeconds"] < 0 ||
          ask["timeoutSeconds"] > 3600 ||
          typeof ask["maxTimeoutSeconds"] !== "number" ||
          !Number.isInteger(ask["maxTimeoutSeconds"]) ||
          ask["maxTimeoutSeconds"] < 0 ||
          ask["maxTimeoutSeconds"] > 3600 ||
          typeof ask["unattendedMinutes"] !== "number" ||
          !Number.isInteger(ask["unattendedMinutes"]) ||
          ask["unattendedMinutes"] < 0 ||
          ask["unattendedMinutes"] > 1440)
      )
        return rpcError(call, -32602, "invalid ask settings");
      const approvals = params?.["approvals"];
      if (
        approvals !== undefined &&
        (!isRecord(approvals) ||
          !exactKeys(approvals, ["unattendedMinutes"]) ||
          typeof approvals["unattendedMinutes"] !== "number" ||
          !Number.isInteger(approvals["unattendedMinutes"]) ||
          approvals["unattendedMinutes"] < 0 ||
          approvals["unattendedMinutes"] > 1440)
      )
        return rpcError(call, -32602, "invalid approval settings");
      const addresses = params?.["addresses"];
      const rawCatalog = isRecord(addresses) ? addresses["settingCatalog"] : undefined;
      const rawValues = isRecord(addresses) ? addresses["settingValues"] : undefined;
      const catalog = rawCatalog === undefined ? undefined : catalogSettings(rawCatalog);
      const valueDelta = rawValues === undefined ? undefined : catalogValues(rawValues);
      if (
        addresses !== undefined &&
        (!isRecord(addresses) ||
          Object.keys(addresses).some(
            (key) =>
              ![
                "modelWrites",
                "replyPerMinute",
                "settingsWrites",
                "settingApprovalSeconds",
                "settingMaxValueChars",
                "privateSessions",
                "sessionSearchSessions",
                "sessionSearchRecords",
                "sessionSearchBudget",
                "settingCatalog",
                "settingValues",
              ].includes(key),
          ) ||
          typeof addresses["modelWrites"] !== "boolean" ||
          !inRange(addresses["replyPerMinute"], 0, 60) ||
          (addresses["settingsWrites"] !== undefined &&
            typeof addresses["settingsWrites"] !== "boolean") ||
          !inRange(addresses["settingApprovalSeconds"], 30, 3600) ||
          !inRange(addresses["settingMaxValueChars"], 64, 4096) ||
          (addresses["privateSessions"] !== undefined &&
            typeof addresses["privateSessions"] !== "boolean") ||
          !inRange(addresses["sessionSearchSessions"], 1, 2000) ||
          !inRange(addresses["sessionSearchRecords"], 100, 20_000) ||
          !inRange(
            addresses["sessionSearchBudget"],
            SESSION_SEARCH_BUDGET_RANGE.min,
            SESSION_SEARCH_BUDGET_RANGE.max,
          ) ||
          (rawCatalog !== undefined && catalog === undefined) ||
          (rawValues !== undefined && valueDelta === undefined) ||
          (rawCatalog !== undefined && rawValues !== undefined))
      )
        return rpcError(call, -32602, "invalid address settings");
      const parallel = params?.["childParallel"];
      if (
        parallel !== undefined &&
        (typeof parallel !== "number" ||
          !Number.isInteger(parallel) ||
          parallel < 1 ||
          parallel > 16)
      )
        return rpcError(call, -32602, "invalid child parallelism");
      const plugins = params?.["plugins"];
      const rawDeadlines = isRecord(plugins) ? plugins["toolDeadlines"] : undefined;
      // A client names the budgets it owns; the per-package ones stay the runtime's own.
      const deadlines =
        rawDeadlines === undefined
          ? undefined
          : parseToolDeadlinePolicy(
              isRecord(rawDeadlines)
                ? { ...DEFAULT_TOOL_DEADLINES, ...rawDeadlines }
                : rawDeadlines,
            );
      if (rawDeadlines !== undefined && deadlines === undefined)
        return rpcError(call, -32602, "invalid plugin tool deadlines");
      const tuning =
        params?.["modelRequest"] === undefined
          ? undefined
          : parseRequestTuning(params["modelRequest"]);
      if (params?.["modelRequest"] !== undefined && tuning === undefined)
        return rpcError(call, -32602, "invalid model request settings");
      const disabled = params?.["disabledProviders"];
      if (
        disabled !== undefined &&
        !(
          Array.isArray(disabled) &&
          disabled.length <= 256 &&
          disabled.every((id) => typeof id === "string" && id !== "")
        )
      )
        return rpcError(call, -32602, "invalid disabled providers");
      const sources = params?.["modelSources"];
      if (
        sources !== undefined &&
        !(
          Array.isArray(sources) &&
          sources[0] === "provider" &&
          sources.every(
            (id, at) =>
              (MODEL_SOURCES as readonly unknown[]).includes(id) && sources.indexOf(id) === at,
          )
        )
      )
        return rpcError(call, -32602, "invalid model sources");
      const custom = params?.["customProviders"];
      if (
        custom !== undefined &&
        !(
          isRecord(custom) &&
          exactKeys(custom, ["enabled", "path"]) &&
          typeof custom["enabled"] === "boolean" &&
          typeof custom["path"] === "string" &&
          custom["path"].length <= 4096
        )
      )
        return rpcError(call, -32602, "invalid custom providers setting");
      const childWork = parseChildWorkPolicy(params?.["childWork"]);
      if (childWork === "invalid") return rpcError(call, -32602, "invalid child work settings");
      const delegation = parseChildDelegation(params?.["childDelegation"]);
      if (delegation === "invalid")
        return rpcError(call, -32602, "invalid child delegation settings");
      const helperModels = parseHelperModels(params?.["helperModels"]);
      if (helperModels === "invalid") return rpcError(call, -32602, "invalid helper models");
      const transport = parseTransportPolicy(params);
      if (typeof transport === "string") return rpcError(call, -32602, transport);
      if (
        !isRecord(rules) ||
        !exactKeys(rules, [
          "transcript",
          "log",
          "patterns",
          "secretFiles",
          ...(Object.hasOwn(rules, "heldMinLength") ? ["heldMinLength"] : []),
          ...(Object.hasOwn(rules, "storedSecrets") ? ["storedSecrets"] : []),
        ]) ||
        (Object.hasOwn(rules, "storedSecrets") && typeof rules["storedSecrets"] !== "boolean") ||
        (Object.hasOwn(rules, "heldMinLength") &&
          (!Number.isInteger(rules["heldMinLength"]) ||
            (rules["heldMinLength"] as number) < 4 ||
            (rules["heldMinLength"] as number) > 64)) ||
        typeof rules["transcript"] !== "boolean" ||
        typeof rules["log"] !== "boolean" ||
        !Array.isArray(rules["patterns"]) ||
        rules["patterns"].length > 32 ||
        !rules["patterns"].every((pattern) => typeof pattern === "string") ||
        !Array.isArray(rules["secretFiles"]) ||
        rules["secretFiles"].length > 32 ||
        !rules["secretFiles"].every((glob) => typeof glob === "string") ||
        typeof seconds !== "number" ||
        !Number.isInteger(seconds) ||
        seconds < 0 ||
        seconds > 600
      )
        return rpcError(call, -32602, "invalid parameters");
      try {
        if (backoff !== undefined) accounts.pause.setUnstatedBackoff(backoff as number[]);
      } catch {
        return rpcError(call, -32602, "invalid backoff schedule");
      }
      accounts.pause.setJitter(seconds * 1000);
      if (refresh !== undefined) usage.setInterval(refresh);
      ctx.childFallbacks = fallbacks;
      approveHelpers(ctx, helperModels);
      ctx.childParallel = parallel;
      ctx.editFormats = formats;
      if (childWork) {
        ctx.childSettings = {
          isolation: childWork.isolation,
          autoApply: childWork.autoApply,
          maxRuntimeMs: childWork.maxRuntimeSeconds * 1000,
          delegation: delegation ?? DEFAULT_CHILD_DELEGATION,
        };
        const chosen = ctx.childSettings.delegation;
        setDelegationStrength(chosen.delegation);
        setDirectorMode(chosen.directorMode);
        childWorktrees.backend = chosen.isolationBackend;
        childWorktrees.ovnfsProgram = chosen.ovnfsPath;
        childWorktrees.directory =
          childWork.worktreeBase === ""
            ? join(ctx.stateDirectory, "worktrees")
            : childWork.worktreeBase;
        childWorktrees.branchPrefix = childWork.branchPrefix;
        childWorktrees.keepAll = childWork.keepWorktrees;
        // The first policy arrives at runtime start; later changes only redirect new children.
        if (!ctx.childPolicyApplied) {
          ctx.childPolicyApplied = true;
          void ctx.sweepLeftovers();
        }
      }
      if (transport.providerRetry) ctx.providerRetry = transport.providerRetry;
      if (transport.providerStall) ctx.providerStall = transport.providerStall;
      if (transport.responsesWebsockets !== undefined)
        ctx.accounts.sockets.set(transport.responsesWebsockets);
      if (transport.museCodeStore !== undefined) ctx.accounts.museStore = transport.museCodeStore;
      if (transport.providerMaxInFlight)
        ctx.providerPermits.capacity = transport.providerMaxInFlight;
      if (transport.providerMaxInFlightBy)
        ctx.providerPermits.limits = new Map(Object.entries(transport.providerMaxInFlightBy));
      if (transport.mcpBudget) ctx.mcpBudget = transport.mcpBudget;
      if (transport.mcpClient) ctx.mcpClient = transport.mcpClient;
      if (transport.liveTuning) {
        const base = transport.liveTuning.basePrompt ?? "builtin";
        // Re-read only on a change, so a missing file warns once and not at every setting edit.
        if (base !== appliedBasePrompt) configureBasePrompt(base, ctx.workspaceDirectory);
        appliedBasePrompt = base;
        ctx.runTools.jobs.setLimits(tuningJobLimits(transport.liveTuning) ?? {});
        if (transport.liveTuning.skillFolders)
          setListedSkillFolders(transport.liveTuning.skillFolders);
      }
      if (transport.pluginIdleStopMinutes !== undefined)
        ctx.pluginIdleStopMinutes = transport.pluginIdleStopMinutes;
      if (transport.modelFallback) ctx.modelFallback.policy = transport.modelFallback;
      if (tuning) {
        ctx.requestTuning = tuning;
        if (!tuning.cacheWarming) closeAllWarmers();
        if (!tuning.cacheKeepalive) closeAllKeepalives();
        prewarmSession(ctx, ctx.seed);
      }
      if (disabled !== undefined) accounts.disabledProviders = new Set(disabled as string[]);
      if (sources !== undefined) accounts.modelSources = sources as ModelSource[];
      if (isRecord(custom)) {
        accounts.customFile.configure(custom["enabled"] as boolean, custom["path"] as string);
        ctx.updateAccountBindings();
      }
      if (deadlines)
        (managedPlugins?.dispatcher ?? options.pluginRoute?.dispatcher)?.setToolDeadlines(
          deadlines,
        );
      if (offline !== undefined) {
        ctx.offline = offline;
        accounts.offline = offline;
      }
      if (isRecord(approvals)) {
        ctx.approvalWindowMs = (approvals["unattendedMinutes"] as number) * 60_000;
        updateIdle();
      }
      if (isRecord(ask))
        runTools.asks.configure({
          enabled: ask["enabled"] as boolean,
          timeoutSeconds: ask["timeoutSeconds"] as number,
          maxTimeoutSeconds: ask["maxTimeoutSeconds"] as number,
          unattendedMinutes: ask["unattendedMinutes"] as number,
        });
      let catalogStale = false;
      if (isRecord(addresses)) {
        // Set only by the trusted client's policy; a run copies it when it is admitted.
        runTools.addresses.writes = addresses["modelWrites"] as boolean;
        if (typeof addresses["replyPerMinute"] === "number")
          runTools.addresses.replyPerMinute = addresses["replyPerMinute"];
        if (addresses["settingsWrites"] !== undefined)
          runTools.addresses.settingsWrites = addresses["settingsWrites"] as boolean;
        if (typeof addresses["settingApprovalSeconds"] === "number")
          runTools.addresses.settingApprovalSeconds = addresses["settingApprovalSeconds"];
        if (typeof addresses["privateSessions"] === "boolean")
          setPrivate(ctx, rpcRequest.connectionId, addresses["privateSessions"]);
        if (typeof addresses["settingMaxValueChars"] === "number")
          runTools.addresses.settingMaxValueChars = addresses["settingMaxValueChars"];
        const search = runTools.addresses.sessionSearch;
        runTools.addresses.sessionSearch = {
          sessions:
            typeof addresses["sessionSearchSessions"] === "number"
              ? addresses["sessionSearchSessions"]
              : search.sessions,
          records:
            typeof addresses["sessionSearchRecords"] === "number"
              ? addresses["sessionSearchRecords"]
              : search.records,
          budget:
            typeof addresses["sessionSearchBudget"] === "number"
              ? addresses["sessionSearchBudget"]
              : search.budget,
        };
        if (catalog !== undefined) {
          runTools.addresses.policySettings = catalog.rows;
          runTools.addresses.policyRevision = catalog.revision;
          runTools.addresses.policyOwner = rpcRequest.connectionId;
        } else if (valueDelta !== undefined) {
          if (
            valueDelta.revision === runTools.addresses.policyRevision &&
            rpcRequest.connectionId === runTools.addresses.policyOwner
          )
            runTools.addresses.policySettings = withValues(
              runTools.addresses.policySettings,
              valueDelta.values,
              valueDelta.sources,
            );
          else catalogStale = true;
        }
      }
      redactor.configure({
        surfaces: { transcript: rules["transcript"], log: rules["log"] },
        patterns: rules["patterns"],
        secretFiles: rules["secretFiles"],
        ...(typeof rules["heldMinLength"] === "number"
          ? { heldMinLength: rules["heldMinLength"] }
          : {}),
        ...(typeof rules["storedSecrets"] === "boolean"
          ? { storedSecrets: rules["storedSecrets"] }
          : {}),
      });
      return response(call, {
        invalidPatterns: redactor.invalidPatterns,
        ...(catalogStale ? { catalogStale } : {}),
      });
    }
    default:
      return UNHANDLED;
  }
}
