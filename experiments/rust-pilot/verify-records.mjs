// Offline consistency checks for the published snapshot. No desktop or build required.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('./records/2026-12-27/', import.meta.url))
const files = new Map()
for (const name of readdirSync(root, { recursive: true })) {
  if (!/\.(jsonl?|csv)$/.test(name)) continue
  const text = readFileSync(join(root, name), 'utf8').trim()
  const key = name.replaceAll('\\', '/')
  assert.doesNotMatch(text, /[a-z]:[\\/]|github_pat_|BEGIN .*PRIVATE KEY/i, key)
  if (key.endsWith('.csv')) {
    const [header, ...lines] = text.split(/\r?\n/)
    assert(lines.length && lines.every(line => line.split(',').length === header.split(',').length), key)
    files.set(key, lines)
  } else {
    files.set(key, key.endsWith('.jsonl') ? text.split(/\r?\n/).map(line => JSON.parse(line)) : JSON.parse(text))
  }
}
assert.equal(files.size, 53, 'Incomplete archive or unexpected data file')
const summary = files.get('comparison.json')
const rows = []
for (const round of [1, 2, 3]) {
  const batch = files.get(`workflows/round-${round}.json`)
  assert.equal(batch.round, round)
  assert.equal(batch.rows.length, 20)
  assert.equal(new Set(batch.rows.map(r => r.host + '/' + r.kind)).size, 20)
  assert(batch.rows.every(r => r.round === round && r.ok && (r.exact || r.kind === 'font')))
  rows.push(...batch.rows)
}
assert.deepEqual(summary.workflowOutcomes, ['cs', 'rust'].map(host => {
  const runs = rows.filter(r => r.host === host)
  const exact = runs.filter(r => r.exact).length
  assert.equal(runs.length, 30)
  return { host, total: runs.length, exact, rounded: runs.length - exact, failed: 0 }
}))
const reports = rows.map(r => r.focus)
for (const [key, value] of files) {
  if (key.startsWith('controls/') && key.endsWith('.json')) reports.push(value.focus)
}
assert.equal(reports.length, summary.focus.reports)
for (const field of ['samples', 'taskIdsTracked', 'foregroundChanges', 'focusChanges', 'pointerChanges', 'clipboardChanges']) {
  assert.equal(reports.reduce((n, r) => n + r[field], 0), summary.focus[field], field)
}
function checkFocus(f) {
  assert(f.fgHook && f.focusHook && f.samples > 0 && f.taskIds === f.taskIdsTracked)
  for (const k of ['foregroundChanges', 'focusChanges', 'pointerChanges', 'clipboardChanges']) assert.equal(f[k], 0, k)
}
reports.forEach(checkFocus)
checkFocus(files.get('checks/workspace/focus.json'))
const frames = files.get('checks/workspace/viewer.jsonl')
assert.deepEqual(frames.filter(f => f.phase === 'live').map(f => f.layers), [2, 2, 1, 2, 1, 2, 1])
assert(frames.findIndex(f => f.phase === 'minimized') > 0)
assert(frames.findIndex(f => f.phase === 'restored') > frames.findIndex(f => f.phase === 'minimized'))
assert(frames.some(f => f.phase === 'idle-live' && f.layers === 2 && f.changed > 1000))
const smoke = files.get('checks/smoke.json').checks
assert.deepEqual(smoke.map(c => c.passed.length), [2, 12])
smoke.forEach(c => checkFocus(c.focus))
const watch = files.get('checks/watch/summary.json')
assert.equal(watch.on.n, watch.off.n)
assert.equal(watch.on.wireBytes, watch.off.wireBytes)
const web = files.get('checks/webview.json')
assert.equal(web.standard.rendered, false)
assert.equal(web.privateStation.rounds.length, 3)
assert(web.privateStation.rounds.every(r => r.trustedClick && r.savedResults === 1))
console.log(`PASS archive: ${files.size} files, ${rows.length} workflows, ${reports.length} focus reports, ${summary.focus.samples} samples`)
