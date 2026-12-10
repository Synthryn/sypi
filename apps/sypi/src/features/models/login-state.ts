import type {
  AgentDisclosure,
  LoginChallenge,
  ModelEntry,
  ProviderEntry,
} from "../../runtime/models.ts";

export interface LoginState {
  readonly stage: "closed" | "providers" | "form" | "challenge" | "done";
  /** The provider list is on screen but still being read. */
  readonly loading: boolean;
  readonly providers: readonly ProviderEntry[];
  readonly storageWarning: string | undefined;
  readonly provider: ProviderEntry | undefined;
  readonly accountId: string;
  readonly model: string;
  /** Whether the list the model is chosen from is showing. */
  readonly choosingModel: boolean;
  readonly options: string;
  /** Values of the `route.*` settings the provider asks for, by setting name. */
  readonly settings: Readonly<Record<string, string>>;
  /** The remote origin the person is being asked to allow; the form waits behind the card. */
  readonly confirm: string | undefined;
  /** The remote origin the person allowed for this form. */
  readonly confirmed: string;
  /** How many characters the key has so far; the key itself never enters this state. */
  readonly secretLength: number;
  /** What was pasted back from a browser sign-in. */
  readonly code: string;
  readonly challenge: LoginChallenge | undefined;
  /** The release of a provider's agent program waiting for the person's approval to be installed. */
  readonly install: AgentDisclosure | undefined;
  /** Whether approving the shown release is an update of an agent already installed. */
  readonly updating: boolean;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly message: string | undefined;
  /** The models the provider listed when it accepted the key, to start on one of them. */
  readonly listed: readonly ModelEntry[];
  /** Why the account lists fewer models than the provider serves, when it does. */
  readonly narrowed: string | undefined;
  /** The key of the listed model the person started on. */
  readonly picked: string | undefined;
}

export const CLOSED: LoginState = {
  stage: "closed",
  loading: false,
  providers: [],
  storageWarning: undefined,
  provider: undefined,
  accountId: "",
  model: "",
  choosingModel: false,
  options: "",
  settings: {},
  confirm: undefined,
  confirmed: "",
  secretLength: 0,
  code: "",
  challenge: undefined,
  install: undefined,
  updating: false,
  busy: false,
  error: undefined,
  message: undefined,
  listed: [],
  narrowed: undefined,
  picked: undefined,
};

export type LoginField = "model" | "options" | "code";
