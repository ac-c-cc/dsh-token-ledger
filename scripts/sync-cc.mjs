/**
 * Mirror this plugin's code into the main-repository copy.
 *
 * Only code, tests and locale files are copied, plus the `description` field of
 * `package.json`. Everything else belongs to the destination repository and must
 * not be overwritten: a blanket copy once downgraded that copy from 0.7.0 to 0.6.0
 * and pulled in fields the monorepo never had.
 *
 * Usage:
 *   node scripts/sync-cc.mjs                # write the destination copy
 *   node scripts/sync-cc.mjs --check        # report drift, exit 1 when different
 *   node scripts/sync-cc.mjs <target>       # explicit destination directory
 *
 * The destination defaults to $CC_PLUGIN_DIR, then to E:/cc/plugins/dsh-usage-ledger.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Files owned by this repository; they must stay byte-identical in the copy. */
const MIRRORED = [
  'lib/index.js',
  'lib/report.js',
  'lib/official-prices.js',
  'client.js',
  'test/client.test.mjs',
  'test/report.test.mjs',
  'test/usage-ledger.test.mjs',
  'locale/en.json',
  'locale/zh.json',
]

/**
 * Files that name the package itself and therefore follow the *destination's*
 * name instead of this repository's: the client bundle registers with
 * `window.__ModuleLoader__.load({ id })` under its own package name, and the
 * client test asserts that id.
 */
const RENAMED_IN_COPY = new Set(['client.js', 'test/client.test.mjs'])

const args = process.argv.slice(2)
const check = args.includes('--check')
const explicit = args.find((arg) => !arg.startsWith('--'))
const target = resolve(explicit ?? process.env.CC_PLUGIN_DIR ?? 'E:/cc/plugins/dsh-usage-ledger')
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')

if (!existsSync(target)) {
  console.error(`sync-cc: destination not found: ${target}`)
  process.exit(2)
}

const sourcePackage = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
const targetPackagePath = join(target, 'package.json')
const targetPackage = JSON.parse(readFileSync(targetPackagePath, 'utf8'))

/** The bytes the copy should hold for one mirrored file. */
function wantedBytes(file) {
  const raw = readFileSync(join(source, file), 'utf8')
  const text = RENAMED_IN_COPY.has(file) ? raw.split(sourcePackage.name).join(targetPackage.name) : raw
  return Buffer.from(text)
}

const drifted = []
for (const file of MIRRORED) {
  const targetPath = join(target, file)
  const wanted = wantedBytes(file)
  const current = existsSync(targetPath) ? readFileSync(targetPath) : null
  if (current !== null && current.equals(wanted)) continue
  drifted.push(file)
  if (!check) {
    writeFileSync(targetPath, wanted)
    console.log(`updated ${file}`)
  }
}

// Version, scripts, keywords and engines are the destination's own fields; only
// the user-facing description is shared.
if (targetPackage.description !== sourcePackage.description) {
  drifted.push('package.json#description')
  if (!check) {
    targetPackage.description = sourcePackage.description
    writeFileSync(targetPackagePath, `${JSON.stringify(targetPackage, null, 2)}\n`)
    console.log('updated package.json#description')
  }
}

if (check) {
  if (drifted.length === 0) {
    console.log(`sync-cc: ${target} is in sync`)
    process.exit(0)
  }
  console.error(`sync-cc: ${drifted.length} item(s) differ in ${target}:`)
  for (const item of drifted) console.error(`  - ${item}`)
  console.error('run `npm run sync:cc` to update the copy')
  process.exit(1)
}

console.log(drifted.length === 0 ? `sync-cc: ${target} was already in sync` : `sync-cc: updated ${drifted.length} item(s) in ${target}`)
