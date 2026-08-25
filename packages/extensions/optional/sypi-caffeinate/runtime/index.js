import { getSelectListTheme, mountBoard } from "@synthryn/sypi-coding-agent/extension-api";
import { BOARD_HINT, createCaffeinateBoard } from "./board.js";
import { CaffeinateController } from "./controller.js";
const COMMANDS = ["display", "sleep", "status", "stop", "help"];
function usage(ctx) {
  ctx.ui.notify(
    "caffeinate: usage /caffeinate | /caffeinate display | /caffeinate sleep | /caffeinate status | /caffeinate stop",
    "warning",
  );
}
function parseCommand(args) {
  const verb = args.trim().toLowerCase();
  if (verb === "") return "";
  if (verb === "on" || verb === "screen") return "display";
  if (verb === "system") return "sleep";
  if (verb === "off") return "stop";
  return COMMANDS.includes(verb) ? verb : "unknown";
}
function argumentCompletions(prefix) {
  const matches = COMMANDS.filter((command) => command.startsWith(prefix.toLowerCase()));
  return matches.length === 0
    ? null
    : matches.map((command) => ({
        value: command,
        label: command,
        description:
          command === "display"
            ? "keep system and display awake"
            : command === "sleep"
              ? "keep system awake while allowing display sleep"
              : command === "stop"
                ? "release the inhibitor"
                : command === "status"
                  ? "show current inhibitor state"
                  : "show command usage",
      }));
}
async function openBoard(controller, ctx) {
  const action = await mountBoard(
    ctx,
    (done) =>
      createCaffeinateBoard(
        controller.mode(),
        controller.isActive(),
        getSelectListTheme(),
        done,
        true,
      ),
    {
      height: "centered",
      title: "caffeinate",
      legend: () => [BOARD_HINT],
      cancelValue: () => undefined,
    },
  );
  if (action === undefined) return;
  if (action.kind === "mode") controller.setMode(ctx, action.mode);
  else if (action.kind === "stop") controller.stopManually(ctx);
  else controller.status(ctx);
}
function handleDirect(command, controller, ctx) {
  if (command === "display" || command === "sleep") {
    controller.setMode(ctx, command);
  } else if (command === "status") {
    controller.status(ctx);
  } else if (command === "stop") {
    controller.stopManually(ctx);
  } else {
    usage(ctx);
  }
}
export function registerCaffeinate(api, options = {}) {
  const controller = new CaffeinateController(options);
  api.on("session_start", (_event, ctx) => controller.sessionStart(ctx));
  api.on("agent_start", (_event, ctx) => controller.agentStart(ctx));
  api.on("agent_end", (_event, ctx) => controller.agentEnd(ctx));
  api.on("session_shutdown", (_event, ctx) => controller.sessionShutdown(ctx));
  api.registerCommand("caffeinate", {
    description: "Control the optional keep-awake inhibitor",
    getArgumentCompletions: argumentCompletions,
    handler: async (args, ctx) => {
      const command = parseCommand(args);
      if (command === "" && ctx.mode === "tui" && ctx.hasUI) {
        await openBoard(controller, ctx);
        return;
      }
      handleDirect(command, controller, ctx);
    },
  });
}
export default function extension(api) {
  registerCaffeinate(api);
}
