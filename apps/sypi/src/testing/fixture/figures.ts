import type { FixtureScript } from "./runtime.ts";

/** A reply with a Mermaid flowchart: drawn as a picture on a graphics route, code elsewhere. */
const diagram: FixtureScript = {
  async run(turn) {
    turn.begin("Draw how a request flows.");
    await turn.say(
      "assistant-1",
      "assistant",
      "Here is the flow:\n\n```mermaid\nflowchart LR\n  A[Request] --> B{Valid?}\n  B -->|yes| C[Handle]\n  B -->|no| D[Reject]\n  C --> E[Respond]\n```\n\nA bad request never reaches the handler.",
    );
  },
};

/** A reply with an SVG figure: drawn with `diagrams.svg` on and librsvg installed, on a graphics route. */
const figure: FixtureScript = {
  async run(turn) {
    turn.begin("Chart the quarter.");
    await turn.say(
      "assistant-1",
      "assistant",
      '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160"><rect x="20" y="80" width="50" height="60" fill="#f16a46"/><rect x="90" y="50" width="50" height="90" fill="#f16a46"/><rect x="160" y="20" width="50" height="120" fill="#f16a46"/><rect x="230" y="60" width="50" height="80" fill="#f16a46"/><text x="20" y="155" font-size="12" fill="#888">Q1  Q2  Q3  Q4</text></svg>\n```',
    );
  },
};

/** A reply with a table that has a column of numbers: charted under it with `diagrams.tableCharts`. */
const tableChart: FixtureScript = {
  async run(turn) {
    turn.begin("Compare the quarters.");
    await turn.say(
      "assistant-1",
      "assistant",
      "Revenue by quarter:\n\n| Quarter | Revenue |\n| --- | ---: |\n| Q1 | $120 |\n| Q2 | $180 |\n| Q3 | $240 |\n| Q4 | $150 |\n\nQ3 was the best.",
    );
  },
};

export const figureScenes = {
  diagram,
  figure,
  "table-chart": tableChart,
};
