import type { Options } from "../../features/diagrams/engine/options.ts";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  sensitive,
  appliesWhen,
  type ReadSetting,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (group: string, label: string) => ({ tab: "Interface", group, label });

const mermaid = boolSetting({
  id: "diagrams.mermaid",
  default: true,
  description: "Draw ```mermaid blocks in replies as pictures; off keeps them as code.",
  ui: ui("Diagrams", "Mermaid"),
});
const dot = boolSetting({
  id: "diagrams.dot",
  default: true,
  description:
    "Draw ```dot and ```graphviz blocks as pictures (needs Graphviz); off keeps them as code.",
  ui: ui("Diagrams", "Graphviz"),
});
const plantuml = boolSetting({
  id: "diagrams.plantuml",
  default: true,
  description: "Draw ```plantuml blocks as pictures (needs PlantUML); off keeps them as code.",
  ui: ui("Diagrams", "PlantUML"),
});
export const svg = boolSetting({
  id: "diagrams.svg",
  default: false,
  description:
    "Draw ```svg blocks in replies as pictures (needs librsvg's rsvg-convert) and invite the agent to use them; off keeps them as code and adds nothing to the agent's instructions. The invitation is read when the runtime starts.",
  ui: ui("Diagrams", "SVG figures"),
});
const tableCharts = boolSetting({
  id: "diagrams.tableCharts",
  default: false,
  description:
    "Draw a bar chart under a table in a reply when it has a column of numbers: the first numeric column, labelled by the first column. Terminals without graphics get a text plot.",
  ui: ui("Diagrams", "Charts under tables"),
});
const tableChartRows = intSetting({
  id: "diagrams.tableChartRows",
  default: 12,
  min: 2,
  max: 60,
  description: "Most table rows that still get a chart; longer tables stay a table.",
  ui: ui("Diagrams", "Chart row limit"),
});
const tableChartHeight = intSetting({
  id: "diagrams.tableChartHeight",
  default: 8,
  min: 2,
  max: 40,
  description: "Height of a chart under a table, in rows.",
  ui: ui("Diagrams", "Chart height"),
});
const showSource = boolSetting({
  id: "diagrams.showSource",
  default: false,
  description: "Start every diagram showing its source instead of the picture.",
  ui: ui("Diagrams", "Start on the source"),
});
const columns = intSetting({
  id: "diagrams.columns",
  default: 90,
  min: 4,
  max: 200,
  description: "Widest a diagram is drawn in the transcript, in cells; it shrinks to fit.",
  ui: ui("Diagrams", "Maximum columns"),
});
const rows = intSetting({
  id: "diagrams.rows",
  default: 30,
  min: 2,
  max: 80,
  description: "Tallest a diagram is drawn in the transcript, in rows.",
  ui: ui("Diagrams", "Maximum rows"),
});
const mermaidEngine = sensitive(
  choiceSetting({
    id: "diagrams.mermaidEngine",
    default: "auto",
    options: ["auto", "builtin", "mmdc"] as const,
    description:
      "Which program draws Mermaid: auto uses the built-in renderer for flowcharts, state and sequence diagrams and mermaid-cli (mmdc) for the rest; builtin never starts mmdc; mmdc always does.",
    ui: ui("Diagram renderers", "Mermaid renderer"),
  }),
);
const mmdcPath = sensitive(
  textSetting({
    id: "diagrams.mmdcPath",
    default: "mmdc",
    description: "mermaid-cli program name (looked up on PATH) or absolute path.",
    ui: ui("Diagram renderers", "mermaid-cli path"),
  }),
);
const dotPath = sensitive(
  textSetting({
    id: "diagrams.dotPath",
    default: "dot",
    description: "Graphviz program name (looked up on PATH) or absolute path.",
    ui: ui("Diagram renderers", "Graphviz path"),
  }),
);
const plantumlPath = sensitive(
  textSetting({
    id: "diagrams.plantumlPath",
    default: "plantuml",
    description: "PlantUML program name (looked up on PATH) or absolute path.",
    ui: ui("Diagram renderers", "PlantUML path"),
  }),
);
const svgPath = sensitive(
  textSetting({
    id: "diagrams.svgPath",
    default: "rsvg-convert",
    description: "librsvg program name (looked up on PATH) or absolute path.",
    ui: ui("Diagram renderers", "rsvg-convert path"),
  }),
);
const mmdcBrowserConfig = sensitive(
  textSetting({
    id: "diagrams.mmdcBrowserConfig",
    default: "",
    empty: true,
    description: "Puppeteer config file given to mermaid-cli (-p), for browsers that need flags.",
    ui: ui("Diagram renderers", "mermaid-cli browser config"),
  }),
);
const mmdcSandbox = appliesWhen(
  sensitive(
    boolSetting({
      id: "diagrams.mmdcSandbox",
      default: true,
      description:
        "macOS: run mermaid-cli in a sandbox with no network and no access to your files; turn off only if your mermaid-cli install cannot start in it.",
      ui: ui("Diagram renderers", "Sandbox mermaid-cli (macOS)"),
    }),
  ),
  { platform: ["darwin"] },
);
const maxWidth = intSetting({
  id: "diagrams.maxWidth",
  default: 1600,
  min: 200,
  max: 8000,
  description: "A picture is shrunk to fit this many pixels wide.",
  ui: ui("Diagram limits", "Maximum width (px)"),
});
const maxHeight = intSetting({
  id: "diagrams.maxHeight",
  default: 1600,
  min: 200,
  max: 8000,
  description: "A picture is shrunk to fit this many pixels tall.",
  ui: ui("Diagram limits", "Maximum height (px)"),
});
const maxSourceChars = intSetting({
  id: "diagrams.maxSourceChars",
  default: 20000,
  min: 100,
  max: 40000,
  description: "Longest diagram source that is drawn; a longer block stays code.",
  ui: ui("Diagram limits", "Longest source"),
});
const scale = intSetting({
  id: "diagrams.scale",
  default: 2,
  min: 1,
  max: 4,
  description: "Pixels per drawing unit: sharper pictures cost more to draw and store.",
  ui: ui("Diagram limits", "Sharpness"),
});
const timeoutSeconds = intSetting({
  id: "diagrams.timeoutSeconds",
  default: 30,
  min: 5,
  max: 120,
  description: "Seconds an external renderer may take before it is stopped.",
  ui: ui("Diagram limits", "Renderer time limit"),
});
const cacheMegabytes = intSetting({
  id: "diagrams.cacheMegabytes",
  default: 64,
  min: 1,
  max: 1024,
  description: "Megabytes of drawn pictures kept for reuse; the least recently used go first.",
  ui: ui("Diagram limits", "Cache size (MB)"),
});

const DIAGRAMS_TEXT = textTable(
  "diagrams",
  { group: "Diagram text" },
  {
    sourceLabel: [
      "show source",
      "Show source button",
      "Button under a diagram that shows its code.",
    ],
    diagramLabel: ["show diagram", "Show diagram button", "Button that goes back to the picture."],
    openLarger: [
      "open larger",
      "Open larger button",
      "Button that opens a drawn diagram in the system image viewer.",
    ],
    cellRoute: [
      "this terminal view cannot show pictures",
      "No pictures note",
      "Why a diagram stays code on a terminal without graphics.",
    ],
    drawing: ["drawing the diagram...", "Drawing note", "Shown while a diagram is being drawn."],
    notDrawn: [
      "not drawn: {why}",
      "Not drawn note",
      "Shown above the code of a diagram that could not be drawn; {why} is the reason.",
    ],
  },
);

export const DIAGRAMS_SETTINGS = [
  mermaid,
  dot,
  plantuml,
  svg,
  tableCharts,
  tableChartRows,
  tableChartHeight,
  showSource,
  columns,
  rows,
  mermaidEngine,
  mmdcPath,
  dotPath,
  plantumlPath,
  svgPath,
  mmdcBrowserConfig,
  mmdcSandbox,
  maxWidth,
  maxHeight,
  maxSourceChars,
  scale,
  timeoutSeconds,
  cacheMegabytes,
  ...Object.values(DIAGRAMS_TEXT),
];

export interface DiagramsConfig extends TextValues<typeof DIAGRAMS_TEXT>, Options {
  readonly mermaid: boolean;
  readonly dot: boolean;
  readonly plantuml: boolean;
  readonly svg: boolean;
  readonly tableCharts: boolean;
  readonly tableChartRows: number;
  readonly tableChartHeight: number;
  readonly showSource: boolean;
  readonly columns: number;
  readonly rows: number;
}

export function diagramsConfig(get: ReadSetting): DiagramsConfig {
  return {
    ...textValues(DIAGRAMS_TEXT, get),
    mermaid: get(mermaid),
    dot: get(dot),
    plantuml: get(plantuml),
    svg: get(svg),
    tableCharts: get(tableCharts),
    tableChartRows: get(tableChartRows),
    tableChartHeight: get(tableChartHeight),
    showSource: get(showSource),
    columns: get(columns),
    rows: get(rows),
    mermaidEngine: get(mermaidEngine),
    mmdcPath: get(mmdcPath),
    dotPath: get(dotPath),
    plantumlPath: get(plantumlPath),
    svgPath: get(svgPath),
    mmdcBrowserConfig: get(mmdcBrowserConfig),
    mmdcSandbox: get(mmdcSandbox),
    maxWidth: get(maxWidth),
    maxHeight: get(maxHeight),
    maxSourceChars: get(maxSourceChars),
    scale: get(scale),
    timeoutSeconds: get(timeoutSeconds),
    cacheMegabytes: get(cacheMegabytes),
  };
}
