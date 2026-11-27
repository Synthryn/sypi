# Image generation (optional)

`@sypi/image-gen` is separately installed; core neither imports nor bundles it. It adds one tool,
`image.generate`, that sends a prompt to an **OpenAI-compatible images endpoint you choose**
(`POST /v1/images/generations`, `b64_json`), saves the pictures as new files in the workspace and
shows them inline in the tool card. It has no model calls and no default server.

## The tool

| Input       | Meaning                                                                          |
| ----------- | -------------------------------------------------------------------------------- |
| `prompt`    | What to draw (required, at most 4000 characters)                                 |
| `size`      | `auto` or `<width>x<height>`; the package setting `size` (1024x1024) is default  |
| `count`     | 1 to 4 pictures                                                                  |
| `reference` | A picture inside the workspace to edit (sent as multipart to the edits endpoint) |

The result is `{ "paths": [...], "size": "1024x1024", "model": "gpt-image-1" }`; `paths` are
absolute. Files are named `<prompt words>-<timestamp>[-n].png` under the configured folder
(default `generated-images/`) and an existing file is never overwritten. The format follows the
bytes the server sent (PNG, JPEG or WebP). Each call needs `tool.invoke` consent and consent for the
network destination.

## Configure

Create the destinations under **Plugins → Network destinations** (a trusted user operation; the
package cannot grant itself any), then store the token once with `client.network.credential.set`.
The host adds `Authorization` at send time; the package never sees the token.

```json
{
  "id": "images",
  "url": "https://api.example.org/v1/images/generations",
  "method": "POST",
  "credentialReference": "images",
  "returnCredentialedResponseBody": true,
  "maxFileBytes": 33554432,
  "allowPrivateAddresses": false,
  "loopbackDevelopment": false
}
```

Then, in the profile editor choose **Plugins → Review package settings**:

```json
[
  {
    "origin": "local:sypi-image-gen",
    "packageId": "image-gen",
    "value": {
      "generations": { "destinationId": "images", "destinationRevision": "actual-host-revision" },
      "edits": { "destinationId": "images-edit", "destinationRevision": "actual-host-revision" },
      "model": "gpt-image-1",
      "size": "1024x1024",
      "folder": "generated-images",
      "responseFormat": "b64_json"
    }
  }
]
```

Only `generations` is required. The base URL lives in the destination (the host allows exactly that
URL for a `POST` destination). `edits` is a second destination for
`/v1/images/edits`, used when a call names a `reference`. `responseFormat: "omit"` leaves out the
`response_format` field for models that reject it (the GPT image models always answer with base64).

## Why a destination needs `maxFileBytes`

Base64 pictures are megabytes, far above the 48 KiB a plugin frame can carry (`maxResponseBytes`).
`maxFileBytes` (1 KiB to 64 MiB) lets the host stream the response straight into a new workspace
file and the reference upload straight from one, so the bytes never travel through the plugin
protocol. Without it the host refuses the request. While saving, the host stops at that size and
withholds the response (and deletes the partial file) if it contains the stored token in plain,
base64 or URL-encoded form. A credentialed destination still needs
`returnCredentialedResponseBody: true`, otherwise the host withholds the body as for every package.

## Limits

- A reference picture must be PNG, JPEG or WebP, inside the workspace, at most 16 MiB; the upload is
  limited by the destination's `maxFileBytes`.
- Redirects are refused; a server that answers with `url` entries instead of base64 is reported with
  the fix (`responseFormat`).
- One image call may take up to 120 s; a POST whose delivery is uncertain is reported and not repeated.
- The model sees only the file paths, not the pictures.

Build as for the other packages: `pnpm install --offline --ignore-workspace --ignore-scripts
--lockfile=false && pnpm run build && pnpm run pack` in this directory. Tests:
`TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts --exclude ".cache/**"
plugins/image-gen/test` from the repository root (after `pnpm run pack`).
