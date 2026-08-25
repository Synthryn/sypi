import {
  CapabilityError,
  CapabilityInvocationSchema,
  CapabilityRegistry,
  createCoreCapabilityModules,
  emptyMultiAgentAdapter,
  inspectExtensions,
} from "./capabilities.js";
import { listFiles, projectDiff, readProjectFile, writeProjectFile } from "./files.js";
import { errorText, json } from "./http.js";
import {
  AgentCommandSchema,
  FileWriteRequestSchema,
  matches,
  parseJson,
  PushSubscriptionSchema,
  TerminalCommandSchema,
} from "./protocol.js";
import { clampedInteger, ENTRY_WINDOW_SIZE, record } from "./server-types.js";
export class RemoteCapabilityService {
  #host;
  #registry = new CapabilityRegistry();
  constructor(host) {
    this.#host = host;
  }
  install() {
    this.#registry.clear();
    const extensions = inspectExtensions(this.#host.api);
    const modules = createCoreCapabilityModules({
      multiAgent: this.#host.multiAgent !== emptyMultiAgentAdapter,
      terminal: true,
      notifications: true,
      projectTrusted: this.#host.context().isProjectTrusted(),
      extensions,
    });
    for (const module of modules) {
      this.#registry.register({
        module,
        invoke: (input) => this.#invokeCapabilityAction(module.id, input),
      });
    }
  }
  manifest(protocolVersion) {
    return this.#registry.manifest(protocolVersion);
  }
  module(id) {
    return this.#registry.module(id);
  }
  legacyCapabilities() {
    const module = (id) => this.#registry.module(id);
    return {
      multiAgent: module("multi-agent")?.status === "available",
      notifications: module("notifications")?.status === "available",
      fileEditor: module("files")?.status !== "unavailable",
      diffs: module("diff")?.status === "available",
      voiceInput: true,
      deviceTts: true,
      offlineMutations: true,
      terminal: module("terminal")?.status === "available",
    };
  }
  async invoke(response, body, route, deviceId) {
    let parsed;
    try {
      parsed = parseJson(body);
    } catch {
      json(response, 400, { error: "invalid JSON" });
      return;
    }
    if (route !== undefined) {
      parsed = { module: route.module, action: route.action, input: parsed };
    }
    if (!matches(CapabilityInvocationSchema, parsed)) {
      json(response, 400, { error: "invalid capability invocation" });
      return;
    }
    try {
      const data =
        parsed.module === "notifications" && parsed.action === "subscribe"
          ? this.#subscribePush(parsed.input, deviceId)
          : await this.#registry.invoke(parsed.module, parsed.action, {
              action: parsed.action,
              value: parsed.input,
            });
      json(response, 200, {
        ok: true,
        module: parsed.module,
        action: parsed.action,
        data,
      });
    } catch (error) {
      if (error instanceof CapabilityError) {
        json(
          response,
          error.code === "unknown-module" || error.code === "unknown-action" ? 404 : 409,
          {
            ok: false,
            code: error.code,
            error: error.message,
          },
        );
        return;
      }
      json(response, 400, { ok: false, error: errorText(error) });
    }
  }
  async #invokeCapabilityAction(module, input) {
    const value = record(input);
    const context = this.#host.context();
    if (module === "multi-agent") {
      const action = typeof value?.["action"] === "string" ? value["action"] : undefined;
      if (action === "command") {
        const provider = this.#host.multiAgent.provider(context.sessionManager.getSessionId());
        if (provider === undefined) throw new Error("multi-agent manager is not active");
        const command = value?.["value"];
        if (!matches(AgentCommandSchema, command)) throw new Error("invalid agent command");
        return provider.command(command);
      }
      return this.#host.multiAgent.snapshots();
    }
    if (module === "session") {
      const action = typeof value?.["action"] === "string" ? value["action"] : undefined;
      if (action === "entries") return this.#entryWindow(value?.["value"]);
      if (action === "new") {
        return context.newSession({ withSession: async (next) => this.#host.bind(next) });
      }
      if (action === "switch") {
        const path = record(value?.["value"])?.["path"];
        if (typeof path !== "string") throw new Error("session path is required");
        const sessions = await this.#host.listManagedSessions();
        if (!sessions.some((session) => session.path === path)) {
          throw new Error("session is not in this project");
        }
        return context.switchSession(path, { withSession: async (next) => this.#host.bind(next) });
      }
      return this.#host.snapshot();
    }
    if (module === "extensions") {
      const action = typeof value?.["action"] === "string" ? value["action"] : undefined;
      const metadata = inspectExtensions(this.#host.api);
      if (action === "commands") return metadata.commands;
      if (action === "tools") return metadata.tools;
      if (action === "command") return this.#invokeExtensionCommand(value?.["value"], metadata);
      return metadata;
    }
    if (module === "files") {
      const action = typeof value?.["action"] === "string" ? value["action"] : undefined;
      const request = value?.["value"];
      if (action === "list") return listFiles(context.cwd, this.#inputPath(request));
      if (action === "read") return readProjectFile(context.cwd, this.#inputPath(request));
      if (action === "write") {
        if (!context.isProjectTrusted()) throw new Error("file writes require a trusted project");
        if (!matches(FileWriteRequestSchema, request)) throw new Error("invalid file write");
        return writeProjectFile(
          context.cwd,
          request.path,
          request.content,
          request.expectedEtag,
          request.acknowledgeSensitive === true,
        );
      }
      return listFiles(context.cwd, "");
    }
    if (module === "diff") {
      const request = record(value?.["value"]);
      const path = request?.["path"];
      return projectDiff(context.cwd, typeof path === "string" ? path : undefined);
    }
    if (module === "terminal") {
      if (!context.isProjectTrusted())
        throw new Error("terminal access requires a trusted project");
      if (!matches(TerminalCommandSchema, value?.["value"]))
        throw new Error("invalid terminal command");
      const command = value["value"];
      if (command.op === "start") return this.#host.terminal.start(command.columns, command.rows);
      const ok =
        command.op === "write"
          ? this.#host.terminal.write(command.id, command.text)
          : command.op === "resize"
            ? this.#host.terminal.resize(command.id, command.columns, command.rows)
            : this.#host.terminal.stop(command.id);
      return { ok };
    }
    throw new CapabilityError("unknown-module", module, "", `unknown capability module: ${module}`);
  }
  #entryWindow(input) {
    const values = record(input);
    const entries = this.#host.context().sessionManager.getEntries();
    const total = entries.length;
    const beforeValue = values?.["before"];
    const limitValue = values?.["limit"];
    const before = clampedInteger(
      typeof beforeValue === "number" ? String(beforeValue) : null,
      total,
      0,
      total,
    );
    const limit = clampedInteger(
      typeof limitValue === "number" ? String(limitValue) : null,
      ENTRY_WINDOW_SIZE,
      0,
      ENTRY_WINDOW_SIZE,
    );
    const start = Math.max(0, before - limit);
    return { entries: entries.slice(start, before), start, total };
  }
  #inputPath(input) {
    const path = record(input)?.["path"];
    return typeof path === "string" ? path : "";
  }
  async #invokeExtensionCommand(input, metadata) {
    const value = record(input);
    const name = value?.["name"];
    const args = value?.["args"];
    if (typeof name !== "string" || typeof args !== "string") {
      throw new Error("extension command name and args are required");
    }
    if (!metadata.commands.some((command) => command.name === name)) {
      throw new Error(`extension command is not enabled: ${name}`);
    }
    const suffix = args.trim();
    const prompt = this.#host.context().prompt;
    if (prompt === undefined) throw new Error("host prompt path is unavailable");
    await prompt(`/${name}${suffix === "" ? "" : ` ${suffix}`}`);
    return { accepted: true, name };
  }
  #subscribePush(input, deviceId) {
    if (!matches(PushSubscriptionSchema, input)) throw new Error("invalid push subscription");
    if (deviceId === undefined) throw new Error("device signature required");
    this.#host.push.subscribe({ deviceId, ...input });
    return { accepted: true };
  }
}
