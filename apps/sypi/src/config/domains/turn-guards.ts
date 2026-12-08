import {
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const knob = { tab: "Runtime", scopes: ["global"], hot: false } as const;
const RESTART = " Read when the runtime starts.";

const flag = (id: string, group: string, label: string, description: string) =>
  boolSetting({
    id,
    default: true,
    description: description + RESTART,
    ui: { tab: knob.tab, group, label },
    scopes: knob.scopes,
    hot: knob.hot,
  });

const loopGuard = flag(
  "model.loopGuard",
  "Turn guards",
  "Stop repeating replies",
  "Stop a reply that repeats the same block of text over and over, drop it, and tell the model to move on.",
);
const loopGuardReasoning = flag(
  "model.loopGuardReasoning",
  "Turn guards",
  "Also stop repeating reasoning",
  "Apply the repeating-reply check to the model's reasoning text too, so a reasoning stream stuck on one block is cut off the same way. Needs the repeating-replies setting on.",
);
const toolLoopGuard = flag(
  "model.toolLoopGuard",
  "Turn guards",
  "Note repeated tool calls",
  "Tell the model when it makes the same tool call with the same arguments several times in a row.",
);
const toolLoopThreshold = intSetting({
  id: "model.toolLoopThreshold",
  default: 5,
  min: 2,
  max: 100,
  description: `Identical tool calls in a row before the model is told it is looping.${RESTART}`,
  ui: { tab: knob.tab, group: "Turn guards", label: "Repeated call threshold" },
  scopes: knob.scopes,
  hot: knob.hot,
});
const toolLoopExempt = sensitive(
  textSetting({
    id: "model.toolLoopExempt",
    default: "wait",
    empty: true,
    pattern: /^[A-Za-z0-9_.-]+(,[A-Za-z0-9_.-]+)*$/u,
    expect: "a comma-separated list of tool names",
    description: `Tools whose repeated calls are never reported as a loop, such as wait, which is meant to be called again. Names the model calls them by.${RESTART}`,
    ui: { tab: knob.tab, group: "Turn guards", label: "Tools exempt from the repeat check" },
    scopes: knob.scopes,
    hot: knob.hot,
  }),
);
const streamAbortRetries = intSetting({
  id: "model.streamAbortRetries",
  default: 1,
  min: 0,
  max: 5,
  description: `How many times a plugin's stream rule may stop a reply mid-stream and have the request made again with the rule told to the model, per turn. 0 stops the reply and ends the turn with a notice instead of retrying. Only matters with a plugin that stops replies, such as stream-rules abort rules.${RESTART}`,
  ui: { tab: knob.tab, group: "Turn guards", label: "Retries after a stream rule stops a reply" },
  scopes: knob.scopes,
  hot: knob.hot,
});
const autoRecover = flag(
  "model.autoRecover",
  "Turn guards",
  "Nudge after an empty or cut-off reply",
  "When a reply is empty or its stream is cut off, tell the model to carry on, up to 2 times in a turn, then ask you what to do.",
);
const todoReminders = flag(
  "todos.reminders",
  "Todos",
  "Remind about unfinished todos",
  "When the model stops while todos are still open, remind it to finish them or mark them done or dropped. Each reminder also counts against the profile's continuations per turn.",
);
const todoRemindersMax = intSetting({
  id: "todos.remindersMax",
  default: 3,
  min: 0,
  max: 20,
  description: `Most todo reminders sent in one turn.${RESTART}`,
  ui: { tab: knob.tab, group: "Todos", label: "Reminders per turn" },
  scopes: knob.scopes,
  hot: knob.hot,
});
const todoUsage = choiceSetting({
  id: "todos.usage",
  default: "balanced",
  options: ["low", "balanced", "high"] as const,
  description: `How readily the model uses the todo list: low keeps it for long work, balanced is the standard guidance, high plans with it and updates it after every step.${RESTART}`,
  ui: { tab: knob.tab, group: "Todos", label: "Todo list usage" },
  scopes: knob.scopes,
  hot: knob.hot,
});
const subscriptionAutoWait = flag(
  "subscription.autoWait",
  "Subscription",
  "Wait out usage limits",
  "Pause requests until a subscription usage window or rate limit resets, then resume by itself. Off, the request fails with the provider's rejection instead; you can still retry by hand.",
);

export const TURN_GUARD_SETTINGS = [
  loopGuard,
  loopGuardReasoning,
  toolLoopGuard,
  toolLoopThreshold,
  toolLoopExempt,
  streamAbortRetries,
  autoRecover,
  todoReminders,
  todoRemindersMax,
  todoUsage,
  subscriptionAutoWait,
] as const;

/** The turn-guard fields of the runtime's `--tuning` argument. */
export function turnGuardTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
): Record<string, unknown> {
  return {
    loopGuard: get(loopGuard),
    loopGuardReasoning: get(loopGuardReasoning),
    toolLoopGuard: get(toolLoopGuard),
    toolLoopThreshold: get(toolLoopThreshold),
    toolLoopExempt: get(toolLoopExempt)
      .split(",")
      .filter((name) => name !== ""),
    streamAbortRetries: get(streamAbortRetries),
    autoRecover: get(autoRecover),
    todoReminders: get(todoReminders),
    todoRemindersMax: get(todoRemindersMax),
    todoUsage: get(todoUsage),
    subscriptionAutoWait: get(subscriptionAutoWait),
  };
}
