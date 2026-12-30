import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { matchedDenyPattern } from "../../../../packages/runtime/src/commands/command-deny.ts";
import {
  commandPieces,
  splitAndChain,
  UNRECOGNISED_WRAPPER,
} from "../../../../packages/runtime/src/commands/compound-command.ts";
import { criticalCommandReason } from "../../../../packages/runtime/src/commands/critical-command.ts";
import {
  gitGuardRefusal,
  type GitGuardConfig,
} from "../../../../packages/runtime/src/commands/git-guard.ts";
import { actionForCall } from "../../../../packages/runtime/src/sessions/command-result.ts";

const critical = (executable: string, ...argv: string[]) =>
  criticalCommandReason(commandPieces(executable, argv), WORKSPACE);
const WORKSPACE = "/srv/work/project";
const scripted = (script: string, cwd = WORKSPACE) =>
  criticalCommandReason(commandPieces("/bin/sh", ["-c", script]), cwd);
const denied = (executable: string, argv: string[], ...patterns: string[]) =>
  matchedDenyPattern(commandPieces(executable, argv), patterns)?.pattern;

describe("critical commands", () => {
  it.each([
    ["/bin/rm", ["-rf", "/"]],
    ["/bin/rm", ["-r", "-f", "~"]],
    ["/bin/rm", ["-fr", "$HOME/"]],
    ["/bin/rm", ["--recursive", homedir()]],
    ["/bin/rm", ["-rf", "/usr/"]],
    ["/bin/chmod", ["-R", "777", "/"]],
    ["/usr/bin/git", ["push", "--force"]],
    ["/usr/bin/git", ["-C", "x", "push", "-f", "origin"]],
    ["/usr/bin/git", ["push", "--force-with-lease"]],
    ["/usr/bin/git", ["push", "origin", "+main"]],
    ["/bin/dd", ["if=/dev/zero", "of=/dev/sda"]],
    ["/sbin/mkfs.ext4", ["/dev/sda1"]],
    ["/bin/sh", ["-c", "ls && rm -rf ~"]],
    ["/bin/bash", ["-c", "echo $(git push -f)"]],
    ["/usr/bin/env", ["FOO=1", "rm", "-rf", "/"]],
  ])("%s %j is critical", (executable, argv) => {
    expect(critical(executable, ...argv)).toBeTypeOf("string");
  });

  it.each([
    ["/bin/rm", ["-rf", "./build"]],
    ["/bin/rm", ["-rf", "~/project/build"]],
    ["/bin/rm", ["file.txt"]],
    ["/bin/rm", ["/"]],
    ["/usr/bin/git", ["push"]],
    ["/usr/bin/git", ["push", "-u", "origin", "main"]],
    ["/usr/bin/git", ["status"]],
    ["/bin/dd", ["if=/dev/zero", "of=./disk.img"]],
    ["/bin/sh", ["-c", "ls && git push origin main"]],
  ])("%s %j is not", (executable, argv) => {
    expect(critical(executable, ...argv)).toBeUndefined();
  });
});

describe("plain ways to delete root or home or to write a disk", () => {
  it.each([
    'rm -rf "${HOME:?}"',
    'rm -rf "${HOME:?unset}"/*',
    "rm -rf ${HOME:-/tmp}",
    "rm -rf ~root",
    "rm -rf ~ann/*",
    "rm -rf /{bin,etc}",
    "rm -rf /{tmp/x,{usr,var}}",
    'for d in /*; do rm -rf "$d"; done',
    'for d in /tmp/a /etc; do rm -rf "${d}"; done',
    "mv image /dev/sda",
    "install image /dev/nvme0n1",
    "blkdiscard /dev/sda",
    "rsync -a --delete empty/ ~/",
    "rsync -a --delete-after empty/ /usr",
    "git push --mirror backup",
    "git push --delete origin main",
    "git push -d origin v1",
    "git push origin :main",
    "git push --prune origin",
  ])("%s is critical", (script) => {
    expect(scripted(script)).toBeTypeOf("string");
  });

  it.each([
    'rm -rf "${HOME:?}/project/build"',
    "rm -rf ~ann/project/build",
    "rm -rf ./{dist,coverage}",
    'for d in ./build/*; do rm -rf "$d"; done',
    'for d in /*; do echo "$d"; done',
    "mv image.iso backup/",
    "install -m 755 tool /usr/local/bin/tool",
    "rsync -a --delete dist/ deploy/site/",
    "rsync -a src/ ~/",
    "git push -u origin dev",
    "git push -o ci.variable=debug origin main",
    "git push --dry-run origin main:main",
  ])("%s is not", (script) => {
    expect(scripted(script)).toBeUndefined();
  });
});

describe("targets named from the working folder", () => {
  it.each([
    "cd / && rm -rf *",
    "cd /; cd usr; rm -rf .",
    "cd -- / ; rm -rf ./*",
    "pushd ~ && rm -rf .*",
    "cd && rm -r -f *",
    "(cd /srv); cd; (cd /srv/work); rm -rf .",
    "rm --recurs -f /",
    "rm -rf /*/",
    "rm -rf /etc/../usr",
    "rm --no-preserve-r -rf x",
    "chmod --rec 777 /etc",
    "cd /etc && chown -R me .",
    "find / -delete",
    "find -L ~ -name '*.bak' -delete",
    "cd /usr && find . -exec rm {} +",
    "shred /dev/sda",
    "echo x | tee -a /dev/nvme0n1",
    "cat image > /dev/disk2",
    "cat image >| /dev/sda",
    "echo x 1>>/dev/rdisk3",
    "cd /dev && cat image > sda",
    "cp image /dev/sdb",
    "dd of=/dev/../dev/sda",
  ])("%s is critical", (script) => {
    expect(scripted(script)).toBeTypeOf("string");
  });

  it.each([
    "rm -rf .",
    "rm -rf * build",
    'rm -rf "$PWD/dist"',
    "cd /tmp/x && rm -rf *",
    "rm --force /etc/hosts.bak",
    "find . -name '*.pyc' -delete",
    "find / -name hosts",
    "shred -u secret.txt",
    "make 2>/dev/null | tee build.log > /dev/null",
    "cat /dev/disk2 > copy.img",
    "cp disk.img sda.backup",
  ])("%s is not", (script) => {
    expect(scripted(script)).toBeUndefined();
  });

  it("reads the folder the command starts in", () => {
    expect(scripted("rm -rf *", "/usr")).toBeTypeOf("string");
    expect(scripted('rm -rf "$PWD"', homedir())).toBeTypeOf("string");
    expect(scripted("rm -rf ..", join(homedir(), "project"))).toBeTypeOf("string");
  });
});

describe("wrapper programs with options", () => {
  it.each([
    ["/usr/bin/nice", ["-n", "10", "git", "push", "--force"]],
    ["/usr/bin/nice", ["-n10", "git", "push", "--force"]],
    ["/usr/bin/env", ["-u", "HOME", "git", "push", "--force"]],
    ["/usr/bin/env", ["-C", "sub", "git", "push", "-f"]],
    ["/bin/sh", ["-c", "exec -a x rm -rf ~"]],
    ["/bin/dash", ["-c", "ls && rm -rf ~"]],
    ["/usr/bin/fish", ["-c", "rm -rf ~"]],
    ["/usr/bin/env", ["-S", "git push --force"]],
    ["/usr/bin/nice", ["--bogus", "ls"]],
  ])("%s %j is critical", (executable, argv) => {
    expect(critical(executable, ...argv)).toBeTypeOf("string");
  });

  it.each([
    ["/usr/bin/nice", ["-n", "10", "ls"]],
    ["/usr/bin/nice", ["-10", "ls"]],
    ["/usr/bin/env", ["-u", "HOME", "ls"]],
    ["/usr/bin/env", ["-i", "FOO=1", "git", "push"]],
    ["/bin/sh", ["-c", "exec -a x ls"]],
    ["/usr/bin/time", ["-p", "ls"]],
  ])("%s %j is not", (executable, argv) => {
    expect(critical(executable, ...argv)).toBeUndefined();
  });

  it("the deny list and the git guard see the program behind option values", () => {
    expect(denied("/usr/bin/nice", ["-n", "10", "git", "push", "--force"], "git push")).toBe(
      "git push",
    );
    expect(denied("/usr/bin/nice", ["-n", "10", "ls"], "git push")).toBeUndefined();
  });
});

describe("shell syntax around a command", () => {
  it.each([
    "if true; then git push --force; fi",
    "if git push --force; then :; fi",
    "if false; then :; elif git push -f; then :; fi",
    "if false; then :; else git push -f; fi",
    "for x in 1; do git push -f; done",
    "while git push -f; do :; done",
    "until git push -f; do :; done",
    "! git push -f",
    "time ! git push -f",
    "{ git push -f; }",
    "(git push -f)",
    "f() { git push -f; }; f",
    "function f { git push -f; }; f",
    "coproc git push -f",
    ">out git push -f",
    "> 'a b' git push -f",
    "2>&1 git push -f",
    "&>out git push -f",
    ">>out <in git push -f",
    "{fd}>out git push -f",
    "git >out push -f",
    "git &>out push -f",
    "git push -f>out",
    "FOO+=1 git push -f",
    "git \\\npush -f",
    'git push "\\\n-f"',
    'echo "$(git push -f "$(pwd)")"',
    "rm -rf ${HOME}",
    "cat <(git push -f)",
    "coproc P { git push -f; }",
    "{ : } always { git push -f }",
    "# don't\ngit push -f",
    "cat <<EOF\ndon't\nEOF\ngit push -f",
    "cat <<-'EOF'\n\t\"\n\tEOF\ngit push -f",
    "cat <<EOF\n'$(git push -f)'\nEOF",
    "bash <<'EOF'\ngit push -f\nEOF",
    "echo \"$(echo ')'; git push -f)\"",
    'echo "$(case x in x) git push -f;; esac)"',
    'echo "$(# )\ngit push -f)"',
    'echo "$\\\n(git push -f)"',
    'echo "${x:-\'}"; git push -f',
    "echo ${x:- #}; git push -f",
    "echo $(( #x )); git push -f",
    "echo $(echo)#; git push -f",
    "echo a\u00a0#; git push -f",
    "echo $'\\''; git push -f",
    "$'\\x67it' push -f",
    'echo "${ git push -f; }"',
    "bash <<<'git push -f'",
    "eval 'git push -f'",
    "trap 'git push -f' EXIT",
    "alias g='git push -f'",
    "x[0]=1 git push -f",
    "builtin eval 'git push -f'",
    "noglob git push -f",
    "repeat 1 git push -f",
    "timeout -s KILL 5 git push -f",
  ])("sees the command in %j", (script) => {
    const pieces = commandPieces("/bin/sh", ["-c", script]);
    expect(criticalCommandReason(pieces, WORKSPACE)).toBeTypeOf("string");
  });

  it.each([
    [["-c", "--", "git push -f"]],
    [["-c", "-e", "git push -f"]],
    [["-c", "-", "git push -f"]],
    [["-c", "-o", "pipefail", "git push -f"]],
    [["-co", "pipefail", "git push -f"]],
    [["-Ec", "git push -f"]],
    [["-xc", "git push -f"]],
    [["-c", "-oerrexit", "git push -f"]],
  ])("reads the script of bash %j", (argv) => {
    expect(critical("/bin/bash", ...argv)).toBeTypeOf("string");
  });

  it.each([
    "echo 'then git push'",
    'echo "if x; then git push; fi"',
    "echo then git push",
    "echo do git push",
    "echo '>' git push",
    "echo hi > git push",
    "grep -r '! git push' .",
    "echo ${HOME} git push",
    'echo "$(date) then git push"',
    "ls >git 2>&1",
    "echo '{' git push",
    "echo hi # ; git push",
    "echo '$(git push)'",
    'echo "\\$(git push)"',
    "grep <<<'git push' x",
    "trap 'rm -f x' EXIT",
    'echo "$(case x in x) echo;; esac) git push"',
    "echo \"$(echo ')') git push\"",
    "ls # don't\necho git push",
    "echo x &>git",
    "timeout 5 echo git push",
  ])("does not see a git push in %j", (script) => {
    expect(denied("/bin/sh", ["-c", script], "git push")).toBeUndefined();
  });
});

it("reads `&>` as bash does for bash and both ways for sh", () => {
  expect(critical("/bin/sh", "-c", "true &>out git push -f")).toBeTypeOf("string");
  expect(critical("/bin/dash", "-c", "true &>out git push -f")).toBeTypeOf("string");
  expect(critical("/bin/zsh", "-c", "{git push -f}")).toBeTypeOf("string");
  expect(denied("/bin/bash", ["-c", "git &>out push"], "git push")).toBe("git push");
  expect(critical("/bin/zsh", "-c", "-oerrexit", "git push -f")).toBeTypeOf("string");
});

describe("what the parser cannot follow goes to a person", () => {
  it.each([
    ["/bin/sh", "eval eval eval git push --force"],
    ["/bin/sh", "cat <<'E'\nE\r\nit's\nE\ngit push --force"],
    ["/bin/bash", ": ${x:-$'\\''}; git push --force #'"],
    ["/bin/bash", ': "$(builtin case)"; git push --force #"'],
    ["/bin/bash", ': "$("if" case)"; git push --force #"'],
    ["/bin/sh", ": $'\\'; git push --force #'"],
    ["/bin/dash", "echo $[ ; git push --force"],
    ["/bin/bash", "$'\\u0067it' push --force"],
    ["/bin/bash", "$'\\U00000067it' push --force"],
    ["/bin/bash", "{git,push,--force}"],
    ["/bin/bash", "FOO=1 {git,'push',--force}"],
    ["/bin/bash", "git {push,--force}"],
    ["/bin/zsh", "git {push,--force}"],
    ["/bin/bash", "git push {origin,--force}"],
    ["/bin/bash", "git push --{force,quiet}"],
    ["/bin/bash", "git push origin {+main,dev}"],
    ["/bin/bash", "git -C . {push,-f}"],
    ["/bin/zsh", "{git,push,--force}"],
    ["/bin/zsh", "=git push --force"],
    ["/bin/zsh", "if [[ 1 ]] git push --force"],
    ["/bin/zsh", "echo $[ #HOME ]; git push --force"],
    ["/bin/zsh", "echo $[ a[1] + $(git push -f) ]"],
    ["/bin/bash", "git -c alias.p=push p --force"],
    ["/bin/bash", "git --config-env alias.p=HOME p"],
    ["/bin/bash", "git --config-env user.name=HOME push --force"],
    ["/bin/bash", "git --attr-source HEAD push --force"],
    ["/bin/bash", "git push --force-w"],
    ["/bin/bash", "echo 'open"],
    ["/bin/bash", 'echo "open'],
    ["/bin/bash", "echo `open"],
    ["/bin/bash", "echo $(open"],
    ["/bin/bash", "echo ${open"],
    ["/bin/bash", "cat <<EOF\nno end"],
    ["/bin/bash", "bash <<'EOF'\n{git,push,-f}\nEOF"],
  ])("%s -c %j is critical", (shell, script) => {
    expect(critical(shell, "-c", script)).toBeTypeOf("string");
  });

  it("checks the operands after a -c script as a command", () => {
    expect(critical("/bin/bash", "-c", '"$@"', "x", "git", "push", "--force")).toBeTypeOf("string");
    expect(critical("/bin/bash", "-c", '"$0" "$@"', "rm", "-rf", "~")).toBeTypeOf("string");
    expect(denied("/bin/sh", ["-c", '"$@"', "x", "git", "push"], "git push")).toBe("git push");
    expect(critical("/bin/sh", "-c", 'echo "$1"', "x", "rm -rf ~")).toBeUndefined();
  });

  it.runIf(process.platform === "darwin")("ignores the case of program names on macOS", () => {
    expect(critical("/bin/sh", "-c", "RM -rf ~")).toBeTypeOf("string");
    expect(critical("/bin/sh", "-c", "Git push -f")).toBeTypeOf("string");
    expect(denied("/bin/sh", ["-c", "GIT push"], "git push")).toBe("git push");
    expect(critical("/bin/sh", "-c", "BASH -c 'rm -rf ~'")).toBeTypeOf("string");
  });
});

describe("everyday commands stay silent", () => {
  const scripts = [
    "git status",
    "git log --oneline -5 | head -n 3",
    "git -c core.pager=cat diff HEAD@{1}",
    "git commit -m \"$(cat <<'EOF'\nfix: don't drop the {a,b} case\n\nIt's `quoted` and $HOME.\nEOF\n)\"",
    "git commit -F - <<EOF\nfix: handle $(date +%F)\nEOF",
    "npm test",
    "pnpm run typecheck && pnpm exec vitest run",
    "rg -n \"it's|don't\" src",
    "rg 'foo\\(\"bar\"\\)' -g '*.ts'",
    "grep -E 'a{2,3}|^=x' file",
    "find . -name '*.ts' -not -path './node_modules/*'",
    "jq '.items[] | {name, id: .[\"id\"]}' data.json",
    'jq -r --arg v "$v" \'select(.v == $v) | "\\(.a)"\' x.json',
    'for f in src/*.ts; do wc -l "$f"; done',
    'for i in {1..3}; do echo "$i"; done',
    "mkdir -p src/{a,b} && ls src",
    'if [[ -f x && $y == *")"* ]]; then cat x; fi',
    "echo $(( 1 << 2 )) $[1+2] $'a\\tb'",
    "case $1 in a) echo a;; *) echo b;; esac",
    "awk '{print $1}' log | sort | uniq -c",
    "sed -i '' 's/a/b/g' \"${file%.*}.txt\"",
    "cat > notes.md <<'EOF'\nIt's {done}\nEOF",
    "sh -c 'wc -l \"$1\"' sh file.txt",
    "if (( (n % 2) == 0 )); then echo even; fi",
    "files=(src/{a,b}.ts)",
    'files+=(docs/{x,y}.md "$f")',
    "(( total = (a + b) * 2 ))",
    "(( (x) == (y) )) || echo differ",
    'for ((i = 0; i < 10; i++)); do echo "$i"; done',
    "x=$(( (1 << 4) | (n % 3) ))",
    'arr=(one two three); echo "${#arr[@]} ${arr[@]:1}"',
    "declare -a pids=({1..4})",
    '[ "$a" = "$b" ] || [ -n "$c" ] && echo ok',
    "test -d dir -a ! -f x && mkdir -p dir",
    "if [[ $n =~ ^[0-9]{1,3}$ ]]; then echo n; fi",
    "git add src/{a,b}.ts && git diff HEAD -- {src,tests}/x",
  ];

  it.each(scripts.flatMap((script) => ["/bin/bash", "/bin/zsh"].map((shell) => [shell, script])))(
    "%s -c %j",
    (shell, script) => {
      expect(critical(shell, "-c", script)).toBeUndefined();
      expect(denied(shell, ["-c", script], "git push")).toBeUndefined();
    },
  );
});

describe("a deny entry's reason", () => {
  it("is returned with the matched pattern", () => {
    const pieces = commandPieces("/usr/bin/git", ["push"]);
    expect(matchedDenyPattern(pieces, ["git push => ask Jarod to push"])).toEqual({
      pattern: "git push",
      reason: "ask Jarod to push",
    });
  });
});

describe("standing deny patterns", () => {
  it("match an argv prefix and nothing looser", () => {
    expect(denied("/usr/bin/git", ["push", "origin"], "git push")).toBe("git push");
    expect(denied("/usr/bin/git", ["-C", "x", "push"], "git push")).toBe("git push");
    expect(denied("/opt/tools/curl", ["-X", "POST", "u"], "/opt/tools/curl -X POST")).toBeDefined();
    expect(denied("/bin/sh", ["-c", "make && git push"], "git push")).toBe("git push");
    expect(denied("/usr/bin/git", ["pull"], "git push")).toBeUndefined();
    expect(denied("/usr/bin/git", ["pushd"], "git push")).toBeUndefined();
    expect(denied("/usr/bin/git", ["push"], "git push --force")).toBeUndefined();
    expect(denied("/usr/bin/git", ["push"], "g.t push", "git .*")).toBeUndefined();
    expect(denied("/usr/local/bin/curl", ["u"], "/usr/bin/curl")).toBeUndefined();
  });
});

describe("&& chains", () => {
  it("split on && with quotes respected", () => {
    expect(splitAndChain(`make build && echo "a && b" && 'git' push`)).toEqual([
      ["make", "build"],
      ["echo", "a && b"],
      ["git", "push"],
    ]);
  });

  it.each([
    "a; b",
    "a | b",
    "a & b",
    "a || b",
    "a > out",
    "echo $(id)",
    "echo `id`",
    'echo "$(id)"',
    "echo $HOME",
    "ls *",
    "a &&",
    "&& a",
    "echo 'open",
    "a\nb",
  ])("refuse %j as opaque", (script) => {
    expect(splitAndChain(script)).toBeUndefined();
  });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "ignore",
  });
const on: GitGuardConfig = { enabled: true, allow: [], deny: [] };
const refusal = (cwd: string, argv: string[], config = on) =>
  gitGuardRefusal(commandPieces("/usr/bin/git", argv), cwd, config);
const dirty = (cwd: string) => writeFileSync(join(cwd, "a.txt"), `${Math.random()}\n`);

describe("git guard", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-git-guard-"));
  const main = join(root, "main");
  const linked = join(root, "linked");
  const plain = join(root, "plain");
  mkdirSync(main);
  mkdirSync(plain);
  git(main, "init", "-q");
  writeFileSync(join(main, "a.txt"), "one\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", linked);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("refuses discarding commands over uncommitted changes in a main checkout only", () => {
    expect(refusal(main, ["reset", "--hard"])).toBeUndefined();
    dirty(main);
    dirty(linked);
    for (const argv of [
      ["reset", "--hard"],
      ["stash"],
      ["checkout", "--", "a.txt"],
      ["restore", "a.txt"],
      ["-C", main, "reset", "--hard"],
    ])
      expect(refusal(main, argv), argv.join(" ")).toContain("main checkout");
    expect(refusal(linked, ["reset", "--hard"])).toBeUndefined();
    expect(refusal(plain, ["reset", "--hard"])).toBeUndefined();
    expect(refusal(main, ["reset", "--hard"], { ...on, enabled: false })).toBeUndefined();
    expect(refusal(main, ["reset", "--hard"], { ...on, allow: ["reset --hard"] })).toBeUndefined();
    expect(refusal(main, ["status"])).toBeUndefined();
    expect(refusal(main, ["stash", "list"])).toBeUndefined();
    expect(refusal(main, ["reset", "--soft", "HEAD~1"])).toBeUndefined();
    expect(refusal(main, ["checkout", "-b", "topic"])).toBeUndefined();
    expect(refusal(main, ["restore", "--staged", "a.txt"])).toBeUndefined();
  });

  it("reads clean's option values, abbreviations and repeated -C as git does", () => {
    git(main, "checkout", "-q", "--", "a.txt");
    writeFileSync(join(main, "new.txt"), "x\n");
    for (const argv of [
      ["clean", "-fdxen"],
      ["clean", "-fd", "-e", "-n"],
      ["clean", "-fd", "--exclude", "--dry-run"],
      ["clean", "-n", "--no-dry-run", "-f"],
    ])
      expect(refusal(main, argv), argv.join(" ")).toContain("git clean");
    expect(refusal(main, ["clean", "-fdn", "-e", "x"])).toBeUndefined();
    expect(refusal(main, ["clean", "--dry"])).toBeUndefined();
    rmSync(join(main, "new.txt"));
    dirty(main);
    for (const argv of [
      ["reset", "--har"],
      ["checkout", "-b", "topic", "-qf"],
      ["checkout", "-b", "topic", "--forc"],
      ["restore", "-S", "-qW", "a.txt"],
      ["restore", "-sSTART", "a.txt"],
      ["-C", main, "-C", ".", "reset", "--hard"],
    ])
      expect(refusal(root, ["-C", main, ...argv]), argv.join(" ")).toContain("main checkout");
    expect(refusal(main, ["restore", "--stag", "a.txt"])).toBeUndefined();
  });

  it("refuses clean only when untracked files exist, and a deny-listed command always", () => {
    git(main, "checkout", "-q", "--", "a.txt");
    expect(refusal(main, ["clean", "-fd"])).toBeUndefined();
    writeFileSync(join(main, "new.txt"), "x\n");
    expect(refusal(main, ["clean", "-fd"])).toContain("git clean");
    expect(refusal(main, ["clean", "-n"])).toBeUndefined();
    rmSync(join(main, "new.txt"));
    const deny = { ...on, deny: ["rebase"] };
    expect(refusal(main, ["rebase", "main"], deny)).toContain("deny list");
    expect(refusal(linked, ["rebase", "main"], deny)).toBeUndefined();
    expect(refusal(main, ["rebase", "main"], { ...deny, allow: ["rebase"] })).toContain(
      "deny list",
    );
  });

  it.each([
    ["switch", "-f", "other"],
    ["switch", "--discard-changes", "other"],
    ["switch", "--discard", "other"],
    ["rm", "-rf", "."],
    ["rm", "--force", "a.txt"],
    ["read-tree", "--reset", "-u", "HEAD"],
    ["checkout-index", "-af"],
    ["reset", "--merge"],
    [`--git-dir=${join(main, ".git")}`, `--work-tree=${main}`, "reset", "--hard"],
    ["--work-tree", main, "checkout", "--", "a.txt"],
    ["--git-dir", "../main/.git", "reset", "--hard"],
  ])("refuses %s %s %s from wherever it is aimed at a dirty main checkout", (...argv) => {
    dirty(main);
    const from = argv[0]?.startsWith("--") ? linked : main;
    expect(refusal(from, argv)).toContain("main checkout");
  });

  it("passes the forms that keep the working tree", () => {
    dirty(main);
    for (const argv of [
      ["switch", "-c", "topic"],
      ["rm", "a.txt"],
      ["rm", "-n", "-f", "a.txt"],
      ["read-tree", "HEAD"],
      ["checkout-index", "-a"],
      [`--work-tree=${linked}`, "-C", linked, "reset", "--hard"],
    ])
      expect(
        refusal(linked, argv.includes("-C") ? argv : ["-C", linked, ...argv]),
        argv.join(" "),
      ).toBeUndefined();
    for (const argv of [
      ["switch", "-c", "topic"],
      ["rm", "a.txt"],
      ["checkout-index", "-a"],
    ])
      expect(refusal(main, argv), argv.join(" ")).toBeUndefined();
  });
});

const spent = (script: string, work = 1_000_000) => {
  const budget = { work, depth: 0 };
  const pieces = commandPieces("/bin/sh", ["-c", script], budget);
  return { gaveUp: pieces.some(([head]) => head === UNRECOGNISED_WRAPPER), budget, pieces };
};
const heredocs = (levels: number): string =>
  levels === 0 ? "x" : `"$(<<a${levels}\n${heredocs(levels - 1)}\na${levels}\n)"`;

describe("parsing is bounded", () => {
  it.each([
    ["nested heredocs", heredocs(30)],
    ["nested substitutions", `echo ${"$(".repeat(5000)}x${")".repeat(5000)}`],
    ["nested parameter expansions", `echo ${"${x:-".repeat(5000)}${"}".repeat(5000)}`],
    ["repeated here-strings", `sh <<<'${"a ".repeat(4000)}' ${"{ sh ".repeat(4000)}`],
    ["many here-strings", `${"<<<a ".repeat(2000)}${"sh { ".repeat(2000)}`],
  ])("gives %s to a person", (_, script) => {
    expect(spent(script).gaveUp).toBe(true);
  });

  it("stops at the first overdraft", () => {
    const script = heredocs(30);
    const { budget } = spent(script, 10_000);
    expect(budget.work).toBeLessThan(0);
    expect(budget.work).toBeGreaterThan(-script.length);
  });

  it("reads a long ordinary script on a small share of the budget", () => {
    const script = `git commit -m "$(cat <<'EOF'\n${"a line of text\n".repeat(2000)}EOF\n)"`;
    const { gaveUp, budget } = spent(script);
    expect(gaveUp).toBe(false);
    expect(budget.work).toBeGreaterThan(800_000);
  });

  it("reads unclosed braces and long flag words in one pass", () => {
    // Either takes minutes if a pattern backtracks over it.
    expect(spent(`echo {${",".repeat(300_000)}`).gaveUp).toBe(false);
    expect(critical("/bin/bash", `-${"c".repeat(300_000)}!`)).toBeUndefined();
  });
});

it("refuses an action over 32 KB before the safety rules read it", () => {
  const call = {
    kind: "command" as const,
    callId: "c",
    executable: "/bin/sh",
    argv: ["-c", ":", "eval", ...Array.from({ length: 253 }, () => "a;".repeat(4096))],
    cwd: ".",
    why: "",
  };
  expect(actionForCall(call, process.cwd())).toMatchObject({
    status: "refused",
    detail: expect.stringContaining("32 KB"),
  });
  expect(actionForCall({ ...call, argv: ["-c", ":"] }, process.cwd()).status).toBe("ready");
});
