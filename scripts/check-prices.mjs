/**
 * Compare the prices this profile charges against DeepSeek's published table.
 *
 * Read-only: fetches the machine-friendly pricing page, extracts the `deepseek-flash`
 * figures and the published peak windows, reads the `usage-ledger` entry from a
 * profile patch file, and reports every route whose periods disagree with the
 * official scheme.
 *
 * Usage:
 *   node scripts/check-prices.mjs                 # default desktop profile
 *   node scripts/check-prices.mjs <patch.yml>     # explicit patch file
 *
 * Exit codes: 0 = in sync, 1 = drift, 2 = could not fetch/parse.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import {
  auditRoutePeriods,
  OFFICIAL_MODEL,
  OFFICIAL_PRICING_SOURCE,
  parseOfficialPrices,
} from '../lib/official-prices.js'

const SOURCE = OFFICIAL_PRICING_SOURCE

/** Load the `usage-ledger` config from one patch file. */
function readProfileConfig(patchPath) {
  const profileDir = dirname(patchPath)
  const require = createRequire(join(profileDir, 'noop.js'))
  let yaml
  try {
    yaml = require('js-yaml')
  } catch {
    throw new Error(`js-yaml is not resolvable from ${profileDir}; run with the profile that hosts this plugin`)
  }
  const parsed = yaml.load(readFileSync(patchPath, 'utf8'))
  const list = Array.isArray(parsed) ? parsed : (parsed?.plugins ?? [])
  const entry = list.find(
    (item) => item?.id === 'usage-ledger' || String(item?.name ?? '').startsWith('dsh-token-ledger'),
  )
  if (entry === undefined) throw new Error(`no usage-ledger entry in ${patchPath}`)
  return entry.config ?? {}
}

const show = (tuple) => `${tuple.input}/${tuple.cacheRead}/${tuple.output}`
const clockText = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

async function main() {
  const patchPath = resolve(process.argv[2] ?? join(homedir(), '.dsh/profiles/desktop/cordis.patch.yml'))
  let markdown
  let lastModified = null
  try {
    const response = await fetch(SOURCE, { headers: { accept: 'text/markdown' } })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    lastModified = response.headers.get('last-modified')
    markdown = await response.text()
  } catch (error) {
    console.error(`check-prices: cannot fetch ${SOURCE}: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  const official = parseOfficialPrices(markdown)
  if (!official.complete) {
    console.error(`check-prices: the published table changed shape (${official.reason}); parsed values are incomplete`)
    console.error('  parsed:', JSON.stringify(official.prices))
    process.exit(2)
  }
  console.log(`官方价目（${OFFICIAL_MODEL}，元 / 百万 token）`)
  console.log(`  空闲: 输入 ${show(official.prices.offPeak)}`)
  console.log(`  高峰: 输入 ${show(official.prices.peak)}`)
  if (official.windows.length > 0) {
    const windows = official.windows.map((window) => `${clockText(window.from)}–${clockText(window.until)}`).join('、')
    const weekdays = official.weekdays === null ? '官方未注明星期' : `周 ${official.weekdays.join(',')}`
    console.log(`  高峰时段: ${windows}（${weekdays}）`)
  }
  // The page publishes no per-price effective date, only its own last update time
  // (when the CDN exposes it). Treat it as "the change was already live by then".
  console.log(`  页面最后更新: ${lastModified ?? '未提供（官方未给出逐档生效日期）'}`)

  let config
  try {
    config = readProfileConfig(patchPath)
  } catch (error) {
    console.error(`check-prices: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  const routes = config.prices ?? {}
  console.log(`\n配置对比（${patchPath}，时区 ${config.timezone ?? '未设置（跟随本机）'}）`)
  const drifted = []
  for (const [route, entry] of Object.entries(routes)) {
    const periods = Array.isArray(entry) ? entry : [entry]
    const problems = auditRoutePeriods(periods, official)
    if (problems.length === 0) console.log(`  ${route}: 一致`)
    else {
      console.log(`  ${route}: ${problems.length} 处差异`)
      for (const problem of problems) console.log(`    - ${problem}`)
      drifted.push(route)
    }
  }
  console.log('\n不参与比对：cacheWrite（官方未公布）、excludeDates 的具体日期（官方无节假日表）、逐档生效日期（官方只给页面更新时间）')

  if (Object.keys(routes).length === 0) {
    console.error('check-prices: the profile has no prices configured')
    process.exit(2)
  }
  if (drifted.length === 0) {
    console.log('\n结论：与官方一致')
    process.exit(0)
  }
  console.log(`\n结论：${drifted.length} 条路由与官方不一致，请更新 ${patchPath} 并重启宿主`)
  process.exit(1)
}

await main()
