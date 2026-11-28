import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A 1x1 PNG. */
export const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export const scratch = (name: string) =>
  realpathSync(mkdtempSync(join(realpathSync(tmpdir()), `sypi-notebook-${name}-`)));

/** A notebook like Jupyter saves it: sorted keys, one-space indent, a final newline. */
export function sample(minor = 5) {
  const id = (n: string) => (minor >= 5 ? { id: n } : {});
  return {
    cells: [
      {
        cell_type: "markdown",
        ...id("intro"),
        metadata: { tags: ["keep"] },
        source: ["# Title\n", "text"],
      },
      {
        cell_type: "code",
        execution_count: 1,
        ...id("load"),
        metadata: { collapsed: true },
        outputs: [
          { name: "stdout", output_type: "stream", text: ["loaded\n", "3 rows\n"] },
          {
            data: { "text/plain": ["   a  b\n", "0  1  2"] },
            execution_count: 1,
            metadata: {},
            output_type: "execute_result",
          },
        ],
        source: ["import pandas as pd\n", "df = pd.DataFrame({'a': [1]})\n", "df"],
      },
      {
        cell_type: "code",
        execution_count: 2,
        ...id("plot"),
        metadata: {},
        outputs: [
          {
            data: { "image/png": PNG, "text/plain": ["<Figure size 640x480>"] },
            metadata: {},
            output_type: "display_data",
          },
          {
            ename: "ValueError",
            evalue: "bad value",
            output_type: "error",
            traceback: [
              "\u001b[0;31m---------\u001b[0m",
              "\u001b[0;31mValueError\u001b[0m: bad value",
            ],
          },
        ],
        source: "plt.plot([1, 2])",
      },
      { cell_type: "raw", ...id("raw"), metadata: {}, source: "raw text" },
    ],
    metadata: {
      kernelspec: { display_name: "Python 3", language: "python", name: "python3" },
      language_info: { name: "python" },
    },
    nbformat: 4,
    nbformat_minor: minor,
  };
}

/** Writes the notebook in the workspace and returns its text. */
export function write(workspace: string, name: string, notebook: unknown = sample()): string {
  const text = `${JSON.stringify(notebook, null, 1)}\n`;
  mkdirSync(join(workspace, name, ".."), { recursive: true });
  writeFileSync(join(workspace, name), text);
  return text;
}
