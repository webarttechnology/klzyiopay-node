# Releasing @klyziopay/node

- Repository: https://github.com/webarttechnology/klyziopay-node
- **Staging** (rehearsal): `@<staging-npm-user>/klyziopay-node`, versions `X.Y.Z-rc.N`, published from the **staging npm account**
- **Production**: [`@klyziopay/node`](https://www.npmjs.com/package/@klyziopay/node), versions `X.Y.Z`, published from the **production npm account** that owns the `klyziopay` organisation

Nothing is moved from one account to the other: an npm version can never be re-used or re-assigned, so production
gets a fresh, clean publish of exactly the commit that passed staging. The staging package is deprecated afterwards.

The SDK code is the same in both. Which API it talks to comes only from the merchant's `baseUrl` and key, so test the
staging package against the **staging API** with a `kp_test_sk_…` key.

## Stage 1: staging

### One-time setup (staging account)

1. Sign up at https://www.npmjs.com/signup and turn on two-factor authentication (https://www.npmjs.com/settings/~/tfa).
2. No organisation needed: the account's own scope `@<staging-npm-user>` is used.

### Publish a staging version

```bash
git checkout main && git pull
git status                                    # must be clean
pnpm install --frozen-lockfile
pnpm staging:set @<staging-npm-user>/klyziopay-node 0.1.0-rc.1
npm login                                     # as the STAGING account
npm whoami                                    # must print <staging-npm-user>
pnpm publish --access public --no-git-checks --tag staging
pnpm staging:restore                          # ALWAYS: puts the production name and version back
git status                                    # clean again
```

- `staging:set` refuses the production name, needs a prerelease version (`-rc.N`) and needs `package.json` and `src/version.ts` committed (restore resets both from git).
- `--no-git-checks` is needed because the two files are changed while publishing. `--tag staging` keeps the `latest` tag free.
- `prepublishOnly` still runs lint, typecheck, tests and build.
- Each fix: commit and push it, then publish the next number (`0.1.0-rc.2`, …). A version number can't be published twice.

### Test the staging version

In an empty folder:

```bash
npm init -y
npm install @<staging-npm-user>/klyziopay-node@staging
node -e "console.log(require('@<staging-npm-user>/klyziopay-node').VERSION)"   # 0.1.0-rc.1
```

Then create a test payment with a `kp_test_sk_…` key and the staging API address as `baseUrl`, open its `checkout_url`, and check a webhook arrives and verifies.

## Stage 2: production

### One-time setup (production account)

1. Sign up a **separate** npm account with the company mailbox, turn on two-factor authentication.
2. Signed in as that account, create the organisation `klyziopay` at https://www.npmjs.com/org/create (free plan, "Unlimited public packages"). It owns the `@klyziopay` scope. Add a second owner under Members.
3. Make the GitHub repository public (Settings → General → Danger Zone → Change visibility), because the npm page links to it.
4. `npm view @klyziopay/node` must answer `E404 Not Found`.

### Publish the production version

Use the same commit that passed staging.

1. Set the release date in `CHANGELOG.md` (`## 0.1.0 (YYYY-MM-DD)`, remove "Not published yet"), commit and push.
2. Tag it: `git tag -a v0.1.0 -m "@klyziopay/node 0.1.0" && git push origin v0.1.0`. If `v0.1.0` already points to an older commit, move it first: `git tag -d v0.1.0 && git push origin :refs/tags/v0.1.0`.
3. Publish:
   ```bash
   npm logout                                  # sign out of the staging account
   npm login                                   # as the PRODUCTION account
   npm whoami
   pnpm install --frozen-lockfile
   pnpm publish --access public                # name @klyziopay/node, version 0.1.0, tag latest
   ```
4. Check: `npm view @klyziopay/node version` prints `0.1.0`. In an empty folder: `npm install @klyziopay/node`, then
   `node -e "console.log(typeof require('@klyziopay/node').KlyzioPay)"` prints `function`.
5. Retire the staging package (staging account): `npm deprecate @<staging-npm-user>/klyziopay-node "Staging only. Use @klyziopay/node."`

## Later releases

1. Update `version` in `package.json` **and** `VERSION` in `src/version.ts` (a test checks they match). Semver: a breaking change needs a new major version (before 1.0.0, a new minor version). Add the CHANGELOG entry. Commit and push.
2. Staging: `pnpm staging:set @<staging-npm-user>/klyziopay-node X.Y.Z-rc.1`, publish as above, `pnpm staging:restore`, test.
3. Production: `git tag -a vX.Y.Z -m "@klyziopay/node X.Y.Z" && git push origin vX.Y.Z`, then `pnpm publish` as the production account.

If a production release is wrong: publish a new version and `npm deprecate @klyziopay/node@X.Y.Z "reason"`. Unpublishing is possible only within 72 hours, and the number can never be used again.
