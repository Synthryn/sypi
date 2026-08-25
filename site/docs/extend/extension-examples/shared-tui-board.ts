/**
 * Shared TUI board - a responsive list and detail overlay
 *
 * Usage: sypi --extension ./site/docs/extend/extension-examples/shared-tui-board.ts
 *
 * Open /shared-tui to try a typed ListDetail inside a BoardShell.
 */

import {
  BoardShell,
  createPickerTheme,
  ListDetail,
  type ExtensionAPI,
  type ListDetailItem,
} from "@synthryn/sypi-coding-agent/extension-api";

type View = "summary" | "files";

const views: readonly ListDetailItem<View>[] = [
  {
    value: "summary",
    label: "Summary",
    description: "Show the high-level project status.",
  },
  {
    value: "files",
    label: "Files",
    description: "Show the files changed in this session.",
  },
];

export default function sharedTuiBoard(api: ExtensionAPI): void {
  api.registerCommand("shared-tui", {
    description: "Open a shared TUI board",
    handler: async (_args, ctx): Promise<void> => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("shared-tui requires TUI mode", "error");
        return;
      }

      const result = await ctx.ui.custom<View | undefined>(
        (_tui, theme, _keybindings, done) => {
          const detail = new ListDetail<View>({
            items: views,
            listTitle: "Views",
            listTheme: createPickerTheme(theme),
            listLegend: false,
            renderDetail: ({ item }) => [
              item.label,
              "",
              item.description ?? "no description",
              "",
              item.value === "summary" ? "No changes are required." : "No files are selected.",
            ],
            onSelect: ({ value }) => done(value),
            onCancel: () => done(undefined),
          });

          return new BoardShell({
            title: "Project views",
            body: detail,
            placement: "centered",
            legend: (width) => [
              width >= 48
                ? "up/down move - tab focus - enter select - esc cancel"
                : "up/down tab enter esc",
            ],
          });
        },
        { overlay: true },
      );

      if (result !== undefined) ctx.ui.notify(`selected ${result}`, "info");
    },
  });
}
