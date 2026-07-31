# Contributing

Make focused changes that preserve the product boundary and user data safety.

```bash
npm ci
npm run check
```

Keep credentials, personal configuration, generated state, and benchmark
results out of commits. Add deterministic tests for changed behavior.

Required behavior belongs in the owning product package. Optional packages use
documented public SDK imports only; they must not depend on repository-root
internals or sibling optional packages.

Preserve MIT attribution in [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES).
