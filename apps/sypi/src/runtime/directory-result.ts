/** The outcome of moving the runtime to another directory. */
export type DirectoryResult =
  | {
      readonly ok: true;
      /** The directory now served, as the runtime resolved it. */
      readonly workspace: string;
      readonly profile: string;
      /** The session the new runtime opened, to show next. */
      readonly sessionId: string | undefined;
    }
  | { readonly ok: false; readonly reason: string };
