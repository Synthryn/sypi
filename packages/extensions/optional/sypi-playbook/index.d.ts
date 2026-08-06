export interface Playbook {
  readonly id: string;
  readonly title: string;
  readonly trigger: {
    readonly pathGlobs?: readonly string[];
    readonly keywords?: readonly string[];
  };
  readonly body: string;
}

export interface PlaybookOptions {
  readonly loadPlaybooks?: () => readonly Playbook[];
}

export function loadPlaybooks(problems?: string[]): Playbook[];
export function matchPlaybooks(playbooks: readonly Playbook[], input: unknown): Playbook[];
export function registerPlaybook(
  api: { on(event: string, handler: unknown): void },
  options?: PlaybookOptions,
): void;
export default function playbookExtension(api: { on(event: string, handler: unknown): void }): void;
