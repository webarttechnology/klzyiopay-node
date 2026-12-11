// Prepares a staging (rehearsal) release of the SDK under another package name, and puts everything back after.
//
//   node scripts/staging.mjs set <package-name> <version>   e.g. set @your-npm-user/klyziopay-node 0.1.0-rc.1
//   node scripts/staging.mjs restore                         puts package.json and src/version.ts back from git
//
// `set` changes only `name` and `version` in package.json and VERSION in src/version.ts (a unit test checks that
// the two versions match). Publish in between with `pnpm publish --access public --no-git-checks --tag staging`.
// The production package (@klyziopay/node) is never published by this flow.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const pkgUrl = new URL('../package.json', import.meta.url);
const versionUrl = new URL('../src/version.ts', import.meta.url);
const [command, name, version] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (command === 'restore') {
  execFileSync('git', ['checkout', '--', 'package.json', 'src/version.ts'], {
    cwd: new URL('..', import.meta.url),
    stdio: 'inherit',
  });
  console.warn('Restored package.json and src/version.ts from git.');
} else if (command === 'set') {
  const dirty = execFileSync('git', ['status', '--porcelain', '--', 'package.json', 'src/version.ts'], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  }).trim();
  if (dirty)
    fail(
      'package.json or src/version.ts has uncommitted changes. Commit them first, because restore resets both from git.',
    );
  if (!name || !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) {
    fail('Give a valid npm package name, e.g. @your-npm-user/klyziopay-node');
  }
  if (name === '@klyziopay/node') fail('That is the production name. Staging must use another name.');
  if (!version || !/^\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/.test(version)) {
    fail('Give a prerelease version, e.g. 0.1.0-rc.1');
  }
  const pkg = JSON.parse(readFileSync(pkgUrl, 'utf8'));
  pkg.name = name;
  pkg.version = version;
  writeFileSync(pkgUrl, `${JSON.stringify(pkg, null, 2)}\n`);
  const src = readFileSync(versionUrl, 'utf8');
  if (!/export const VERSION = '[^']*';/.test(src)) fail('src/version.ts has an unexpected format.');
  writeFileSync(
    versionUrl,
    src.replace(/export const VERSION = '[^']*';/, `export const VERSION = '${version}';`),
  );
  console.warn(`Staging: ${name}@${version}. Publish, then run: node scripts/staging.mjs restore`);
} else {
  fail('Usage: node scripts/staging.mjs set <package-name> <version> | restore');
}
