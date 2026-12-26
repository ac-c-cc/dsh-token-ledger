/**
 * Compare the prices this profile charges against DeepSeek's published table.
 *
 * Read-only: fetches the machine-friendly pricing page, extracts the `deepseek-flash`
 * figures (the model every local route points at), reads the `usage-ledger` entry from
 * a profile patch file, and reports any period whose numbers no longer match.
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
import { OFFICIAL_MODEL, OFFICIAL_PRICING_SOURCE, parseOfficialPrices } from '../lib/official-prices.js'

const SOURCE = OFFICIAL_PRICING_SOURCE

/** Metrics used for the comparison, in display order. */
const METRICS = [
  { key: 'cacheRead' },
  { key: 'input' },
  { key: 'output' },
]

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
  const entry = list.find((item) => item?.id === 'usage-ledger' || item?.name === 'dsh-usage-ledger')
  if (entry === undefined) throw new Error(`no usage-ledger entry in ${patchPath}`)
  return entry.config ?? {}
}

/** The comparable numbers of one configured period. */
function tupleOf(period) {
  return { input: period.input, cacheRead: period.cacheRead ?? 0, output: period.output }
}

const sameTuple = (left, right) => METRICS.every((metric) => Number(left[metric.key]) === Number(right[metric.key]))
const show = (tuple) => `${tuple.input}/${tuple.cacheRead}/${tuple.output}`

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
    console.error('check-prices: the published table changed shape; parsed values are incomplete')
    console.error('  parsed:', JSON.stringify(official.prices))
    process.exit(2)
  }
  console.log(`官方价目（${OFFICIAL_MODEL}，元 / 百万 token）`)
  console.log(`  空闲: 输入 ${show(official.prices.offPeak)}`)
  console.log(`  高峰: 输入 ${show(official.prices.peak)}`)
  if (official.window !== null) console.log(`  时段: ${official.window}`)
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
    const peak = periods.filter((period) => period.daily !== undefined)
    const offPeak = periods.filter((period) => period.daily === undefined)
    const problems = []
    if (peak.length === 0) problems.push('缺少高峰档（没有 daily 窗口）')
    for (const period of peak) {
      if (!sameTuple(tupleOf(period), official.prices.peak)) problems.push(`高峰档 ${show(tupleOf(period))} ≠ 官方 ${show(official.prices.peak)}`)
    }
    if (offPeak.length !== 1) problems.push(`兜底谷价档应恰好 1 条，实际 ${offPeak.length} 条`)
    for (const period of offPeak) {
      if (!sameTuple(tupleOf(period), official.prices.offPeak)) problems.push(`谷价档 ${show(tupleOf(period))} ≠ 官方 ${show(official.prices.offPeak)}`)
    }
    if (problems.length === 0) console.log(`  ${route}: 一致`)
    else {
      console.log(`  ${route}: ${problems.length} 处差异`)
      for (const problem of problems) console.log(`    - ${problem}`)
      drifted.push(route)
    }
  }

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
