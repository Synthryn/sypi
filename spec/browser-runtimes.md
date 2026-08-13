# Browser runtime artifact contract

Revision 1 defines the external browser binaries that the bundled web
extension may recognize, download, or run. The core web path remains plain
HTTP and requires none of them.

## User contract

- No browser runtime may require an account, API key, token, or subscription.
- A page fetch, search, research call, startup, or runtime detection must not
  download or update a browser.
- Every managed install requires an explicit Settings confirmation displaying
  the runtime, fixed version, license, download size, and install location.
- Installation and activation are separate. Installing a binary does not make
  it a fallback unless the user enables it.
- Enabled runtimes form an ordered profile list. Plain HTTP remains the first
  fetch tier; the list is consulted only for a JavaScript shell or remembered
  JavaScript-dependent domain.
- Managed artifacts install under
  `<state>/web/browsers/<runtime>/<version>/`. A temporary directory is renamed
  into place only after size, SHA-256, extraction, and executable validation.
- Managed artifacts never update in place. A new version requires a new spec
  revision and a distinct version directory.
- Removal targets only the selected managed runtime version and requires
  confirmation. System and user-managed runtimes are never removed by SyPi.

## Network and process contract

- Download sources and every redirect must use credential-free HTTPS. Redirect
  hosts are restricted to the artifact publisher's fixed allowlist.
- Browser page traffic must use the host private-address classifier. Managed
  and detected Chrome-family browsers and Lightpanda run behind a loopback-only
  proxy that validates every HTTP request and HTTPS tunnel, then connects to a
  checked resolved address to prevent DNS rebinding.
- Browsers use the honest `sypi-web` User-Agent. Chromium sandboxing remains
  enabled. Browser output is capped at 20 MiB, execution is time-bounded, and
  session shutdown terminates active child processes.
- Lightpanda runs with `LIGHTPANDA_DISABLE_TELEMETRY=true`, private-network
  blocking, a response-size cap, and the guarded proxy.
- Crawl4AI is user-managed. SyPi does not install its Python package or
  Playwright browser. Its existing initial-target guard remains mandatory.

## Catalog

System-detected Google Chrome, Chromium, Microsoft Edge, Brave, and Vivaldi
have no managed artifact. Crawl4AI is also user-managed. Obscura 0.2.0 appears
as security-blocked metadata and cannot be installed or enabled.

Chrome artifact paths are relative to
`https://storage.googleapis.com/chrome-for-testing-public/152.0.7977.42/`.
Lightpanda artifact names are relative to
`https://github.com/lightpanda-io/browser/releases/download/0.3.3/`.
Obscura metadata names are relative to
`https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.0/`.

| Runtime               | Platform     | Artifact                                        | Download bytes | SHA-256                                                            |
| --------------------- | ------------ | ----------------------------------------------- | -------------: | ------------------------------------------------------------------ |
| Chrome Headless Shell | darwin-arm64 | `mac-arm64/chrome-headless-shell-mac-arm64.zip` |       97949765 | `4cca5044201c5472469d26bef44a24aa2ec2e0ce2d1ef4959b8dae3fa662cec1` |
| Chrome Headless Shell | darwin-x64   | `mac-x64/chrome-headless-shell-mac-x64.zip`     |      102544108 | `f5dc6fc2a0009b5503fffad9006d2dc7bfc6f0650c2cbbeb1b294676cf74a97a` |
| Chrome Headless Shell | linux-x64    | `linux64/chrome-headless-shell-linux64.zip`     |      119483791 | `129686a270d84ac4637c614802c554634aa827aa13214216f81e0a0b9410f8cf` |
| Chrome Headless Shell | win32-x64    | `win64/chrome-headless-shell-win64.zip`         |      119496271 | `deb28f3f311f684d48677167f02887b9f65864e4520fb0932e1cc254b4203b22` |
| Lightpanda            | darwin-arm64 | `lightpanda-aarch64-macos`                      |       66269944 | `1ef236a72e63975cf8acc7430e52dd31af5fff27a0b62ba81876eb8dde3e18e2` |
| Lightpanda            | darwin-x64   | `lightpanda-x86_64-macos`                       |       69304840 | `631cec32766d2f98f1005e3af6af74794fb55cc28d193d97176cfa21f1d26d0c` |
| Lightpanda            | linux-arm64  | `lightpanda-aarch64-linux`                      |      145113816 | `db35c06ee074a79c2e039965c404e578748c1d22cb296e853461970ea0c2945f` |
| Lightpanda            | linux-x64    | `lightpanda-x86_64-linux`                       |      139469968 | `b6ab613846f5291cc6bafd7f44ffb9718df51bf00eb83954e1fc5d7f52c7b886` |
| Obscura (blocked)     | darwin-arm64 | `obscura-aarch64-macos-no-render.tar.gz`        |       42925397 | `ee7aa69feb092483bd6e579451b6f299b6094a70dfc54031a467bfe435d8f42e` |
| Obscura (blocked)     | darwin-x64   | `obscura-x86_64-macos-no-render.tar.gz`         |       44673711 | `a513c3a508a70868219d11e91ecbebe9f512f2b3a7a5ed540e8c516bf0f9a96a` |
| Obscura (blocked)     | linux-arm64  | `obscura-aarch64-linux-no-render.tar.gz`        |       48772000 | `8e605898303e1b532ab55038680c5c0d1261904c9328b99617af6882827d6a74` |
| Obscura (blocked)     | linux-x64    | `obscura-x86_64-linux-no-render.tar.gz`         |       46953068 | `475893d6e2b3734f385ac3dba256a57a94f747441e8c260305c88ac62445bea2` |
| Obscura (blocked)     | win32-x64    | `obscura-x86_64-windows-no-render.zip`          |       39876530 | `12075f6ef99e7d187969ac787a614702c8943d5a5bd4569d9ee1dbaea640cb5d` |

Obscura 0.2.0 remains blocked because its current release has open
memory/runtime denial-of-service defects and cannot preserve the configured
outbound identity. Its artifact metadata may be used only to assess a future
release; no blocked artifact is an install candidate.
