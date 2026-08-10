import { clampLines, SelectList } from "@synthryn/sypi-tui";
export const BOARD_HINT = "up/down move · enter use · a add · e edit · d delete · q/esc close";
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 18,
  maxPrimaryColumnWidth: 48,
};
const MAX_LABEL_CHARS = 60;
const ACTION_ADD = "\u0000add";
const ACTION_EDIT = "\u0000edit";
const ACTION_DELETE = "\u0000delete";
const ACTION_CLOSE = "\u0000close";
function collapse(text) {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > MAX_LABEL_CHARS ? `${flat.slice(0, MAX_LABEL_CHARS - 1)}…` : flat;
}
export function buildPromptRows(prompts) {
  return prompts.map((prompt) => ({
    value: prompt.id,
    label: collapse(prompt.name),
    description: `${prompt.content.length} chars`,
  }));
}
function prefixedPointerContext(context, prefix) {
  return {
    publish: (region) => context.publish({ ...region, id: `${prefix}-${region.id}` }),
    offset: (rows, columns = 0) => prefixedPointerContext(context.offset(rows, columns), prefix),
  };
}
function pointerContext(context, prefix) {
  return context === undefined ? undefined : prefixedPointerContext(context, prefix);
}
export function createPromptBoard(prompts, listTheme, done, framed = false) {
  let selectedPromptId = prompts[0]?.id;
  const list = new SelectList(buildPromptRows(prompts), BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  const actions = new SelectList(
    [
      { value: ACTION_ADD, label: "add prompt", description: "a" },
      {
        value: ACTION_EDIT,
        label: "edit selected",
        description: "e",
        disabled: selectedPromptId === undefined,
      },
      {
        value: ACTION_DELETE,
        label: "delete selected",
        description: "d",
        disabled: selectedPromptId === undefined,
      },
      { value: ACTION_CLOSE, label: "close board", description: "q/esc" },
    ],
    4,
    listTheme,
    BOARD_LAYOUT,
  );
  list.onSelectionChange = (item) => {
    selectedPromptId = item.value;
  };
  list.onSelect = (item) => done({ kind: "use", id: item.value });
  list.onCancel = () => done(undefined);
  actions.onSelect = (item) => {
    if (item.value === ACTION_ADD) {
      done({ kind: "add" });
      return;
    }
    if (item.value === ACTION_CLOSE) {
      done(undefined);
      return;
    }
    if (selectedPromptId === undefined) return;
    done({
      kind: item.value === ACTION_EDIT ? "edit" : "delete",
      id: selectedPromptId,
    });
  };
  actions.onCancel = () => done(undefined);
  const handleInput = (data) => {
    if (data === "q") {
      done(undefined);
      return;
    }
    if (data === "a") {
      done({ kind: "add" });
      return;
    }
    if ((data === "e" || data === "d") && selectedPromptId !== undefined) {
      done({ kind: data === "e" ? "edit" : "delete", id: selectedPromptId });
      return;
    }
    list.handleInput(data);
  };
  const inputLayer = {
    pointerPolicy: list.inputLayer.pointerPolicy,
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
      else list.inputLayer.handleInput(event);
    },
  };
  return {
    cancelClaim: list.cancelClaim,
    inputLayer,
    render(width, context) {
      const promptLines =
        prompts.length === 0
          ? [width <= 20 ? "scheduler: empty" : "scheduler: no saved prompts - press a to add one"]
          : list.render(width, pointerContext(context, "prompt"));
      const actionContext = pointerContext(context?.offset(promptLines.length), "action");
      const lines = [...promptLines, ...actions.render(width, actionContext)];
      if (!framed) lines.push(BOARD_HINT);
      return clampLines(lines, width);
    },
    handleInput,
    invalidate() {
      list.invalidate();
      actions.invalidate();
    },
  };
}
