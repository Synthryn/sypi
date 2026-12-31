/** The runtime closed the connection instead of answering the sign-in: a wrong credential, or a version that does not take what this client sends. */
export class SignInRefused extends Error {
  constructor() {
    super("private runtime authentication failed");
    this.name = "SignInRefused";
  }
}
