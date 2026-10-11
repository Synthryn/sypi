# Core profile examples

These editable JSON documents use the current internal `PortableCoreProfile` v1
transfer format. They are examples for creating local profile copies, not private
store files or an authorization mechanism.

Read a document and pass it to `previewProfileImport(document)` on the trusted
peer returned by `createRemoteProfilePeer`. Review the preview warnings before
calling `importProfile(document, displayName)`. Import creates a fresh local
identity that can be edited and saved independently; it does not update this
source document or follow another profile.

The templates intentionally contain no account or credential binding. Preview
warns that auth is unbound (`auth-bindings-unbound`); an import does not choose a
provider or account. The documents grant no permissions and request no authority.
They contain no selected Skills or optional packages, and importing them does
not install or activate anything.
