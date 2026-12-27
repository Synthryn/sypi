import { spawnSync } from "node:child_process";
const q = (v) => `"${v.replace(/["\\]/g, "\\$&")}"`;
const root = "C:\\Program Files\\Git\\";
const ascii = (n) => `echo ${"x".repeat(n)} | wc -c; echo 'end'`;
const words = (n) => `echo ${"x ".repeat(n / 2)} | wc -c; echo 'end'`;
const lines = (n) => `cat <<'EOF' | wc -c\n${"abcdefghi\n".repeat(n / 10)}EOF\necho 'end'`;
const run = (label, exe, args, options) => {
  const r = spawnSync(exe, args, { encoding: "utf8", ...options });
  const o = r.stdout ?? "";
  process.stdout.write(
    [
      label,
      "| out",
      o.length,
      JSON.stringify(o.slice(-24)),
      "| code",
      r.status,
      r.error?.code ?? "",
      JSON.stringify((r.stderr ?? "").slice(0, 160)),
    ].join(" ") + "\n",
  );
};
for (const [kind, make] of Object.entries({ ascii, words, lines }))
  for (const exe of ["bin\\bash.exe", "usr\\bin\\bash.exe"])
    for (const n of [3000, 4000, 8000, 8200, 9000, 16000, 31000]) {
      const env = {
        SystemRoot: process.env.SystemRoot,
        MSYS_NO_PATHCONV: "1",
        MSYS2_ARG_CONV_EXCL: "*",
        PATH: `${root}usr\\bin`,
      };
      const s = make(n);
      run(`${kind} ${exe} ${n} quoted `, root + exe, ['"-c"', q(s)], {
        env,
        windowsVerbatimArguments: true,
        argv0: `"${root}${exe}"`,
      });
      run(`${kind} ${exe} ${n} bare-c `, root + exe, ["-c", q(s)], {
        env,
        windowsVerbatimArguments: true,
        argv0: `"${root}${exe}"`,
      });
      run(`${kind} ${exe} ${n} nodeown`, root + exe, ["-c", s], { env });
      run(`${kind} ${exe} ${n} env    `, root + exe, ['"-c"', q('eval "$SYPI_SCRIPT"')], {
        env: { ...env, SYPI_SCRIPT: s },
        windowsVerbatimArguments: true,
        argv0: `"${root}${exe}"`,
      });
    }
