import type { Configuration, Manager } from "./config.ts";
import type { Group } from "./detect.ts";
import type { Os } from "./system.ts";
import { installVersion } from "./version.ts";

export interface Hint {
  readonly manager: string;
  readonly command: string;
}
type Recipe = (version: string, tool: string) => string;
const major = (version: string) => version.split(".")[0] as string;
const at = (version: string, separator = "@") =>
  version === "latest" ? "" : `${separator}${version}`;

/** Install commands per language group and version manager (or system package manager). */
const RECIPES: Readonly<Record<string, Readonly<Record<string, Recipe>>>> = {
  node: {
    mise: (v) => `mise use node@${v}`,
    asdf: (v) => `asdf install nodejs ${v} && asdf set nodejs ${v}`,
    volta: (v) => `volta install node@${v}`,
    fnm: (v) => `fnm install ${v} && fnm use ${v}`,
    nvm: (v) => `nvm install ${v}`,
    brew: (v) => `brew install node${at(major(v))}`,
    apt: () => "sudo apt install nodejs npm",
    winget: () => "winget install OpenJS.NodeJS.LTS",
  },
  "package-manager": {
    corepack: (v, t) =>
      t === "npm" || t === "bun"
        ? ""
        : `corepack enable && corepack prepare ${t}@${v === "latest" ? "latest" : v} --activate`,
    volta: (v, t) => `volta install ${t}${at(v)}`,
    mise: (v, t) => `mise use ${t}@${v}`,
    brew: (_, t) => (t === "bun" ? "brew install oven-sh/bun/bun" : `brew install ${t}`),
    apt: (_, t) => `sudo apt install ${t}`,
    winget: (_, t) => (t === "npm" ? "winget install OpenJS.NodeJS.LTS" : `winget install ${t}`),
  },
  python: {
    mise: (v) => `mise use python@${v}`,
    asdf: (v) => `asdf install python ${v} && asdf set python ${v}`,
    pyenv: (v) => `pyenv install ${v} && pyenv local ${v}`,
    brew: (v) => `brew install python${at(v.split(".").slice(0, 2).join("."))}`,
    apt: (v) =>
      `sudo apt install python${v === "latest" ? "3" : v.split(".").slice(0, 2).join(".")}`,
    winget: (v) =>
      `winget install Python.Python.${v === "latest" ? "3.12" : v.split(".").slice(0, 2).join(".")}`,
  },
  rust: {
    rustup: (v) =>
      `rustup toolchain install ${v === "latest" ? "stable" : v} && rustup override set ${v === "latest" ? "stable" : v}`,
    mise: (v) => `mise use rust@${v}`,
    asdf: (v) => `asdf install rust ${v} && asdf set rust ${v}`,
    brew: () => "brew install rustup && rustup-init",
    apt: () => "sudo apt install rustup",
    winget: () => "winget install Rustlang.Rustup",
  },
  go: {
    mise: (v) => `mise use go@${v}`,
    asdf: (v) => `asdf install golang ${v} && asdf set golang ${v}`,
    brew: () => "brew install go",
    apt: () => "sudo apt install golang-go",
    winget: () => "winget install GoLang.Go",
  },
  java: {
    sdkman: (v) => `sdk install java ${v === "latest" ? "" : `${v}-tem`}`.trim(),
    mise: (v) => `mise use java@${v}`,
    asdf: (v) => `asdf install java temurin-${v} && asdf set java temurin-${v}`,
    brew: (v) => `brew install openjdk${at(major(v))}`,
    apt: (v) => `sudo apt install openjdk-${v === "latest" ? "21" : major(v)}-jdk`,
    winget: (v) => `winget install EclipseAdoptium.Temurin.${v === "latest" ? "21" : major(v)}.JDK`,
  },
  docker: {
    brew: () => "brew install --cask docker",
    apt: () => "sudo apt install docker.io",
    winget: () => "winget install Docker.DockerDesktop",
  },
  tool: {
    mise: (v, t) => `mise use ${t}${at(v)}`,
    brew: (_, t) => `brew install ${t}`,
    apt: (_, t) => `sudo apt install ${t}`,
    winget: (_, t) => `winget install ${t}`,
  },
};
const ORDER: readonly string[] = [
  "mise",
  "asdf",
  "volta",
  "fnm",
  "nvm",
  "pyenv",
  "rustup",
  "sdkman",
  "corepack",
];
const SYSTEM: Readonly<Record<Os, string>> = { macos: "brew", linux: "apt", windows: "winget" };
/** Programs whose presence says which version managers the person uses. */
export const MANAGER_PROGRAMS: readonly string[] = [...ORDER, "brew", "apt-get", "winget"];

export interface Situation {
  /** The version managers found on this machine. */
  readonly managers: ReadonlySet<string>;
  readonly platform: Os;
}

/** Commands that put `tool` at `wanted`: the configured manager first, then the ones installed, then the system's package manager. */
export function hintsFor(
  group: Group,
  tool: string,
  wanted: string,
  situation: Situation,
  config: Pick<Configuration, "manager" | "hintsShown">,
): Hint[] {
  const recipes = RECIPES[group] ?? {};
  const version = installVersion(wanted);
  const preferred: Manager[] = config.manager === "auto" ? [] : [config.manager];
  const order = [
    ...preferred,
    ...ORDER.filter((name) => situation.managers.has(name)),
    SYSTEM[situation.platform],
  ];
  const out: Hint[] = [];
  for (const name of order) {
    const make = recipes[name];
    const command = make?.(version, tool) ?? "";
    if (command !== "" && !out.some((item) => item.manager === name))
      out.push({ manager: name, command });
  }
  return out.slice(0, config.hintsShown);
}

/** The commands to start a stopped container engine. */
export const startDocker = (platform: Os): Hint =>
  platform === "macos"
    ? { manager: "open", command: "open -a Docker" }
    : platform === "linux"
      ? { manager: "systemd", command: "sudo systemctl start docker" }
      : { manager: "start", command: 'start "" "Docker Desktop"' };
