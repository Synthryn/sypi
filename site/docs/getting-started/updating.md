# Updating

Update the source checkout, reinstall its locked dependencies, and rebuild the
packages before starting a new session.

```bash
git pull
npm ci
npm run build:packages
```

Review the incoming changes first if the checkout contains local work. Updating
the checkout does not modify profiles, sessions, credentials, or optional
package selections in your sypi state directory.

For a repeatable build, use a specific commit instead of the branch tip:

```bash
git checkout <commit>
npm ci
npm run build:packages
```

See [Installation](installation.md) for the build prerequisites and state
location.
