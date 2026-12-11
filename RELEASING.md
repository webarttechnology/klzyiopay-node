# Releasing @klyziopay/node

- Package: [`@klyziopay/node`](https://www.npmjs.com/package/@klyziopay/node) on npm (public, scoped)
- Repository: https://github.com/webarttechnology/klyziopay-node (`repository`, `homepage` and `bugs` in `package.json` point here)

## One-time setup

1. **Repository:** make it public on GitHub (Settings → General → Danger Zone → Change visibility). npm links to it from the package page, and the link is dead for everyone else while it is private.
2. **npm account:** sign up at https://www.npmjs.com/signup with the company mailbox, confirm the email, and turn on two-factor authentication (https://www.npmjs.com/settings/~/tfa).
3. **npm organisation:** create `klyziopay` at https://www.npmjs.com/org/create on the free plan ("Unlimited public packages"). The organisation is what owns the `@klyziopay` scope. Add a second person as owner.
4. **Name check:** `npm view @klyziopay/node` must answer `E404 Not Found`. Nothing reserves the name until the first publish.

## First release (0.1.0)

1. Set the release date in `CHANGELOG.md` (`## 0.1.0 (YYYY-MM-DD)`) and remove "Not published yet".
2. Check and build:
   ```bash
   pnpm install --frozen-lockfile
   pnpm lint && pnpm typecheck && pnpm test && pnpm build
   pnpm pack --dry-run      # only dist/, README.md, CHANGELOG.md, LICENSE, package.json
   ```
3. First commit and push (the repository has no commits yet):
   ```bash
   git add .
   git status               # no node_modules/, dist/ or .env in the list
   git commit -m "Initial release 0.1.0"
   git push -u origin main
   ```
4. Tag the release: `git tag v0.1.0 && git push origin v0.1.0`
5. Publish:
   ```bash
   npm login
   npm whoami               # must print the company account
   pnpm publish --access public
   ```
   `prepublishOnly` runs lint, typecheck, tests and build first. npm asks for the 2FA code (or add `--otp 123456`).
6. Check: `npm view @klyziopay/node version` prints `0.1.0`. In an empty folder, run `npm install @klyziopay/node`, then
   `node -e "console.log(typeof require('@klyziopay/node').KlyzioPay)"`, which should print `function`.

## Later releases

1. Update `version` in `package.json` **and** `VERSION` in `src/version.ts` (a unit test checks they match). Semver: a breaking change to the public API needs a new major version (before 1.0.0, a new minor version).
2. Add the version at the top of `CHANGELOG.md` with the date.
3. `pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck && pnpm test && pnpm build`
4. `git commit -am "Release X.Y.Z" && git tag vX.Y.Z && git push origin main --tags`
5. `pnpm publish` (beta: give it a version like `0.2.0-beta.0` and run `pnpm publish --tag beta`).

A version number can never be published twice, even after unpublishing (only possible within 72 hours). If a release is wrong, publish a new version and run `npm deprecate @klyziopay/node@X.Y.Z "reason"`.
