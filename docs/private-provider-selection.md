# Private provider selection

`startPrivateRuntimeApplication` accepts one default `provider` and an optional
`additionalProviders` list of trusted in-process provider bindings. The default
continues to seed a new profile. Additional bindings are available for explicit
profile selection; the runtime never picks the first configured alternative.

Each provider binding is identified by its exact
`credentialReference`/`modelReference` pair. Those references and the label may
be projected to the authenticated user client; the provider's account data,
fetcher, and credential bytes are not. Do not put a secret in a label or
reference. Duplicate pairs are rejected because a profile could not distinguish
them. A profile containing an unavailable or mixed pair has no configured next
destination and is not sent to any provider.

The private peer returned by `createRemoteProfilePeer` can call
`listProviderBindings()` and
`selectProviderBinding(profileId, credentialReference, modelReference)`. The
selection edits the existing profile draft only. Use `saveDraft` to persist it
or `discardDraft` to restore the saved pair. A submitted request keeps the
binding captured at admission; a later draft change applies only to later
submissions.

Saved selections resolve after restart only when the same reference pair is
provided again by trusted bootstrap configuration. This path does not add CLI
key entry, credential storage, live account discovery, or a native selection
screen.
