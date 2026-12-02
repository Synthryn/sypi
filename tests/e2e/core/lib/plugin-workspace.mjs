// A small project every plugin has something to say about: a git repo with an uncommitted change, scripts, a spec, logs, a notebook, a coverage report.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOTEBOOK = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {},
  cells: [
    {
      cell_type: "code",
      id: "c1",
      metadata: {},
      execution_count: 1,
      source: "print(1)\n",
      outputs: [{ output_type: "stream", name: "stdout", text: "1\n" }],
    },
    { cell_type: "markdown", id: "c2", metadata: {}, source: "# Title\n" },
  ],
};

const OPENAPI = `openapi: 3.0.3
info: { title: Pets, version: "1.0" }
paths:
  /pets:
    get:
      operationId: listPets
      summary: List pets
      responses: { "200": { description: ok } }
`;

/** Writes the project into `dir` (an empty folder) and commits it, then leaves one edit and one new file uncommitted. */
export function seedPluginWorkspace(dir) {
  const put = (path, text) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  put("src/index.ts", "export const answer: number = 42;\n");
  put(
    "package.json",
    JSON.stringify({
      name: "demo",
      scripts: { test: "node -e \"console.log('ok')\"", build: "echo built" },
    }),
  );
  put(
    "README.md",
    "# demo\n\nSee the [guide](docs/guide.md) and the [missing page](docs/missing.md).\n",
  );
  put("docs/guide.md", "# Guide\n\nStart here.\n");
  put("Makefile", "build:\n\techo building\n");
  put("openapi.yaml", OPENAPI);
  put("app.log", "INFO started\nERROR boom happened\nINFO done\n");
  put("data.json", '{"a":[1,2,3],"b":{"c":"d"}}');
  put("a.ipynb", JSON.stringify(NOTEBOOK));
  put("coverage/lcov.info", "SF:src/index.ts\nDA:1,1\nDA:2,0\nend_of_record\n");
  put("HEARTBEAT.md", "- [ ] check the build\n");
  const git = (...args) =>
    spawnSync("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.invalid", ...args], {
      cwd: dir,
    });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "initial");
  put("README.md", "# demo\n\nChanged after the first commit.\n");
  put("notes.txt", "not committed\n");
}
