/** What the runtime says a meta address names (`@session/abc`) when the person follows a link to it. */
export interface AddressControl {
  /** The text a meta address names, masked as the agent's own read is; refuses with the runtime's reason. Never writes. */
  readAddress?(
    address: string,
  ): Promise<
    { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string }
  >;
  /** The address kinds the runtime resolves now, core and enabled packages'; `undefined` when it cannot say. */
  addressKinds?(): Promise<readonly string[] | undefined>;
}
