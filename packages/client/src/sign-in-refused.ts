/** The runtime closed the connection instead of answering the sign-in: a wrong credential, or a version that does not take what this client sends. */
export class SignInRefused extends Error {
  /**
   * A digest of the credential, when the runtime said that it does not accept it. Without that it may
   * also be a relay whose runtime is away, or an older runtime, which closes without a word.
   */
  readonly credential: string | undefined;
  constructor(credential?: string) {
    super("private runtime authentication failed");
    this.name = "SignInRefused";
    this.credential = credential;
  }
}
