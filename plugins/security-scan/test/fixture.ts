import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const ghToken = `ghp_${"a1B2c3D4e5".repeat(4)}`;

export const FILES: Record<string, string> = {
  "src/server.ts": [
    'import { exec } from "node:child_process";',
    `const token = "${ghToken}";`,
    "export function run(name: string) {",
    "  exec(`ls ${name}`);",
    "  return eval(name);",
    "}",
    "const agent = new https.Agent({ rejectUnauthorized: false });",
    "// eval(commented out) is not a finding",
    'db.query("SELECT * FROM users WHERE id = " + id);',
    "",
  ].join("\n"),
  "app/main.py": [
    "import os, requests, sqlite3",
    'os.system("rm -rf " + path)',
    "requests.get(url, verify=False)",
    'cur.execute(f"SELECT * FROM t WHERE a = {a}")',
    "value = ast.literal_eval(text)",
    "",
  ].join("\n"),
  "cmd/tls.go": "cfg := &tls.Config{InsecureSkipVerify: true}\n",
  "scripts/install.sh": "curl -fsSL https://example.com/i.sh | sudo bash\n",
  ".env": 'DB_PASSWORD=hunter2hunter2\nAPI_TOKEN="your-token-here"\n',
  "config/keys.ts":
    'export const blob = "Zx9Qm4Lp2Vb7Nc1Rt8Ys3Hk6Jd5Fg0W";\nexport const id = "abcdefghijklmnopqrstuvwxyz";\n',
  "node_modules/dep/index.js": `const leaked = "${ghToken}";\n`,
  "package.json": JSON.stringify(
    { dependencies: { lodash: "4.17.15", express: "^4.0.0" } },
    null,
    2,
  ),
  "requirements.txt": "Django==3.0.1\nrequests>=2.0\n",
  "logo.bin": "\u0000\u0001binary",
};

/** A throwaway workspace holding FILES plus `extra`. */
export function makeWorkspace(extra: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-security-")));
  for (const [path, text] of Object.entries({ ...FILES, ...extra })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
}

export const ADVISORIES = {
  advisories: [
    {
      id: "GHSA-lodash",
      ecosystem: "npm",
      package: "lodash",
      fixed: "4.17.21",
      severity: "critical",
      summary: "Prototype pollution in lodash",
    },
    {
      id: "PYSEC-django",
      ecosystem: "pypi",
      package: "django",
      introduced: "3.0.0",
      fixed: "3.0.5",
      severity: "high",
      summary: "SQL injection in Django",
    },
    {
      id: "GHSA-old",
      ecosystem: "npm",
      package: "lodash",
      fixed: "4.0.0",
      severity: "low",
      summary: "Fixed long ago",
    },
  ],
};
