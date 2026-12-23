import assert from 'node:assert/strict'
import test from 'node:test'
import { checkFile, reportFor } from '../scripts/sync-drive.mjs'

const previous = { source: 'Roughcut', for_date: '2026-04-01', sent_at: '2026-04-01T23:38:00+08:00', notify: false }
const now = Date.parse('2026-04-02T23:41:00+08:00')
const header = '📽 剪輯日報 04-02（四）\n\n'
const idle = header + '（自上次推播無變動）💤'
const edit = header + '▎《測試》\n已調整 1 場\n🎬 全劇 2/3 場\n📊 自上次推播：場次有變動但總長未變'
function state(text, sent_at = '2026-04-02T15:39:00Z') {
  return { last_push_at: sent_at, latest: { sent_at, text } }
}

test('Idle notice stays silent, scene edits at zero time delta count', () => {
  const empty = reportFor(state(idle), previous, now)
  assert.equal(empty.notify, false)
  assert.equal(empty.report, undefined)
  const active = reportFor(state(edit), previous, now)
  assert.equal(active.notify, true)
  assert.equal(active.report, edit)
  assert.equal(active.for_date, '2026-04-02')
  assert.equal(reportFor(state(edit), active, now + 7200000), active)
})

test('Late sync keeps its next-day date and is not lost to an idle notice or a newer edit', () => {
  const late = reportFor(state(edit), previous, now + 9 * 60000)
  assert.equal(late.for_date, '2026-04-03')
  const tomorrow = now + 86400000
  const sent = new Date(tomorrow).toISOString()
  assert.equal(reportFor(state(idle, sent), late, tomorrow), late)
  const second = edit.replace('04-02', '04-03')
  assert.equal(reportFor(state(second, sent), late, tomorrow).report, edit + '\n\n' + second)
})

test('Two successive late evenings retain the report due at 23:55', () => {
  const late = now + 10 * 60000
  const first = reportFor(state(edit), previous, late)
  for (const text of [idle, edit]) {
    const second = reportFor(state(text, '2026-04-03T15:50:00Z'), first, late + 86400000)
    assert.equal(second.for_date, '2026-04-04')
    assert.equal(second.notify, text === edit)
    assert.deepEqual(second.due_today, first)
  }
})

test('Stale, future, mismatched, malformed and regressing reports never notify', () => {
  assert.equal(reportFor(state(edit), previous, now + 86400000).notify, false)
  assert.throws(() => reportFor(state(edit), previous, now - 180000))
  assert.throws(() => reportFor({ ...state(edit), last_push_at: previous.sent_at }, previous, now))
  assert.throws(() => reportFor(state('broken'), previous, now))
  assert.throws(() => reportFor(state(edit, '2026-03-31T01:00:00Z'), previous, now))
})

test('Verification may only stamp the same silent baseline', () => {
  const baseline = state(edit, '2026-04-01T15:38:00Z')
  assert.deepEqual(reportFor(baseline, previous, now, '123'), { ...previous, verified_run: '123' })
  assert.throws(() => reportFor(state(edit), previous, now, '123'))
  assert.throws(() => reportFor(baseline, { ...previous, notify: true, report: edit }, now, '123'))
})

test('Reject wrong target or wider sharing', () => {
  const meta = { name: 'Roughcut-Dot.txt', mimeType: 'text/plain', trashed: false, capabilities: { canEdit: true },
    permissions: [{ type: 'user', role: 'owner' }, { type: 'user', role: 'writer', emailAddress: 'service' }] }
  checkFile(meta, 'service')
  assert.throws(() => checkFile(meta, 'wrong-service'))
  assert.throws(() => checkFile({ ...meta, trashed: true }, 'service'))
  assert.throws(() => checkFile({ ...meta, permissions: [...meta.permissions, { type: 'anyone' }] }, 'service'))
})
