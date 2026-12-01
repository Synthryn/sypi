/** What the runtime says a meta address names (`@agents/peers`), and what completion may offer. */
export interface AddressControl {
  /** The text a meta address names; refuses with the runtime's reason. */
  readAddress?(
    address: string,
  ): Promise<
    { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string }
  >;
  /** The address kinds, and for a kind its ids (`kind` empty: kinds only). */
  listAddresses?(kind: string): Promise<
    | {
        readonly ok: true;
        readonly kinds: readonly string[];
        readonly entries: readonly { readonly path: string; readonly detail: string }[];
      }
    | { readonly ok: false; readonly reason: string }
  >;
}
