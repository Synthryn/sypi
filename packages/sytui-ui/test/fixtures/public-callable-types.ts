import { Button, Chart, CommandPalette, Editor, Panel, Text } from "../../dist/index.js";

Button({ label: "Open", commandId: "open" });
Chart({ points: [], maxValue: 10 });
CommandPalette({ items: [], query: "" });
Panel({ label: "status", children: Text({ text: "ready" }) });
Editor({ label: "message", value: "draft" });

// @ts-expect-error Exported component callables reject misspelled literal keys.
Button({ label: "Open", commmandId: "open" });

const typoButton = { label: "Open", commmandId: "open" };
// @ts-expect-error Exported component callables reject misspelled variable keys.
Button(typoButton);

const typoChart = { points: [], maxVlaue: 10 };
// @ts-expect-error Every catalogue callable shares the closed public boundary.
Chart(typoChart);

const typoPalette = { items: [], query: "", selecctedId: "first" };
// @ts-expect-error Catalogue callables reject unknown keys on variables too.
CommandPalette(typoPalette);

const typoEditor = { label: "message", valu: "draft" };
// @ts-expect-error Every public component callable rejects unknown variable keys.
Editor(typoEditor);
