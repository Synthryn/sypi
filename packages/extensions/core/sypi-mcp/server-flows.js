/**
 * The `/mcp` board's add (`a`) and remove (`d`) actions: servers are written to
 * and dropped from the active profile's `mcp` block through forms, never by
 * hand-edited JSON. Both flows preserve every other field of the block, and an
 * escape at any add step aborts, writing nothing.
 */
import {
  getSelectListTheme,
  pickValue,
  resolveActiveProfileName,
  runForm,
} from "@synthryn/sypi-coding-agent/extension-api";
import { reconnectOne } from "./connect.js";
/** A server name is a filesystem-safe, tool-prefix-safe token. */
const MCP_NAME_RE = /^[a-zA-Z0-9._-]+$/;
/**
 * Split a command line into `command` + `args` on whitespace. Quoting is not
 * interpreted: a quoted argument containing a space would be split, so the form
 * says so and an argument that needs one has to be written into the profile's
 * `mcp` block by hand.
 */
function stdioConfig(line) {
  const parts = line
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "");
  const [command = "", ...args] = parts;
  return args.length > 0 ? { command, args } : { command };
}
/**
 * Write one server into the active profile's `mcp` block, preserving every
 * other field. `updateScopedSettings` persists the block to the active global
 * profile, exactly where `readScopedSettings` reads it from.
 */
function addServerToProfile(ctx, name, config) {
  ctx.updateScopedSettings("mcp", (current) => ({ ...current, [name]: config }));
}
/** Drop one server from the active profile's `mcp` block, preserving every other field. */
function removeServerFromProfile(ctx, name) {
  if (ctx.readScopedSettings("mcp") === undefined) return;
  ctx.updateScopedSettings("mcp", (current) => {
    const mcp = { ...current };
    Reflect.deleteProperty(mcp, name);
    return mcp;
  });
}
/**
 * The `/mcp` board's `a` action: a form (name → transport → command|url)
 * that writes `profile.mcp` and connects the new server live. Returns whether
 * a server was added; an escape at any step aborts, writing nothing.
 */
export async function runAddFlow(ctx, deps, state, ensureTool, onPrompts) {
  const existing = new Set(Object.keys(ctx.readScopedSettings("mcp") ?? {}));
  const nameStep = {
    kind: "input",
    key: "name",
    title: "server name",
    placeholder: "e.g. github",
    validate: (value) => {
      const name = value.trim();
      if (name === "") return "name required";
      if (!MCP_NAME_RE.test(name)) return "use letters, digits, . _ - only";
      if (existing.has(name)) return `"${name}" already configured`;
      return undefined;
    },
  };
  const transportItems = [
    { value: "stdio", label: "stdio", description: "run a local command" },
    { value: "http", label: "http", description: "connect to a remote url" },
  ];
  const theme = getSelectListTheme();
  // The whole add form floats over the transcript as centered surfaces:
  // the name text step through the centered `Input`, the transport as a centered
  // pick, and the detail text step likewise — no step drops to an anchored dialog.
  const nameResult = await runForm(ctx, [nameStep], theme, "centered");
  if (nameResult.aborted) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const name = (nameResult.values["name"] ?? "").trim();
  const transport = await pickValue(ctx, transportItems, theme, "centered");
  if (transport === undefined) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const detailStep =
    transport === "http"
      ? {
          kind: "input",
          key: "url",
          title: "server url",
          placeholder: "https://host/mcp",
          validate: (value) =>
            /^https?:\/\/\S+$/.test(value.trim()) ? undefined : "must be an http(s) url",
        }
      : {
          kind: "input",
          key: "command",
          title: "command",
          placeholder: "e.g. npx -y @scope/mcp-server (split on spaces, no quoting)",
          validate: (value) => (value.trim() === "" ? "command required" : undefined),
        };
  const second = await runForm(ctx, [detailStep], theme, "centered");
  if (second.aborted) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const config =
    transport === "http"
      ? { url: (second.values["url"] ?? "").trim() }
      : stdioConfig(second.values["command"] ?? "");
  addServerToProfile(ctx, name, config);
  await reconnectOne(ctx, deps, state, ensureTool, onPrompts, name);
  ctx.ui.notify(`mcp: added ${name}`, "info");
  return true;
}
/**
 * The `/mcp` board's `d` action: confirm, then drop the hovered server from
 * `profile.mcp` and from the live state (closing its client). Its tools vanish
 * from op:list/op:call immediately; only the one `mcp` tool itself lingers
 * until a reload — SyPi exposes no unregister seam.
 */
export async function runRemoveFlow(ctx, state, name) {
  const profileName = resolveActiveProfileName(ctx.cwd, ctx.isProjectTrusted());
  const confirmed = await ctx.ui.confirm(
    "remove mcp server",
    `remove "${name}" from profile "${profileName}"?`,
  );
  if (!confirmed) {
    ctx.ui.notify("mcp: remove cancelled", "info");
    return;
  }
  removeServerFromProfile(ctx, name);
  state.connections.find((conn) => conn.server === name)?.client.close();
  state.connections = state.connections.filter((conn) => conn.server !== name);
  state.failed = state.failed.filter((server) => server.server !== name);
  state.inactive = state.inactive.filter((server) => server.name !== name);
  ctx.ui.notify(`mcp: removed ${name}`, "info");
}
