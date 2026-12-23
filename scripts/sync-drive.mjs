import { sign } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const DAY = 86400000
const tokenURL = 'https://oauth2.googleapis.com/token'
const stateURL = 'https://ntxqnvgpvshqwodagupt.supabase.co/rest/v1/summary_state?select=last_push_at,latest:snapshot-%3Elatest_message&id=eq.singleton&limit=1'

function timestamp(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw Error('Invalid timestamp')
  return Date.parse(value)
}

export function reportFor({ last_push_at, latest }, previous, now, verifyRun) {
  const sent = timestamp(latest.sent_at)
  const old = timestamp(previous.sent_at)
  if (previous.source !== 'Roughcut' || typeof previous.notify !== 'boolean' ||
      sent !== timestamp(last_push_at) || sent > now || sent < old)
    throw Error('Inconsistent report state')
  if (verifyRun) {
    if (sent !== old || previous.notify || previous.report) throw Error('Verification requires an idle baseline')
    return { ...previous, verified_run: verifyRun }
  }
  if (sent === old) return previous

  // Taipei UTC+8. Leave five minutes for Drive before the 23:55 check.
  const taipei = now + 8 * 3600000
  const day = new Date(taipei + 10 * 60000).toISOString().slice(0, 10)
  const data = { source: 'Roughcut', sent_at: latest.sent_at, for_date: day, notify: false }
  // Two late runs in a row must not replace tonight's pending report before Dot reads it.
  const today = new Date(taipei).toISOString().slice(0, 10)
  if (day !== today) {
    const due = [previous, previous.due_today].find(item => item?.notify && item.for_date === today)
    if (due) {
      const { due_today, ...report } = due
      data.due_today = report
    }
  }
  const text = latest.text.trim()
  const pending = previous.notify && previous.for_date === day
  if (now - sent >= DAY || /^📽 剪輯日報 [^\n]+\n+（自上次推播無變動）💤$/u.test(text))
    return pending ? previous : data
  if (!text.startsWith('📽 剪輯日報 ') ||
      !['▎《', '🎬 全劇 ', '📊 自上次推播'].every(part => text.includes(part)))
    throw Error('Unrecognized report')
  const report = pending && previous.report !== text ? previous.report + '\n\n' + text : text
  return { ...data, notify: true, report }
}

async function request(service, url, options) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20000) })
  if (!response.ok) throw Error(service + ' HTTP ' + response.status)
  return response
}

async function googleToken({ client_email, private_key }) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const iat = Math.floor(Date.now() / 1000)
  const claims = { iss: client_email, scope: 'https://www.googleapis.com/auth/drive',
    aud: tokenURL, iat, exp: iat + 3600 }
  const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode(claims)
  const signature = sign('RSA-SHA256', Buffer.from(unsigned), private_key).toString('base64url')
  const response = await request('OAuth', tokenURL, {
    method: 'POST', body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + signature
    })
  })
  return (await response.json()).access_token
}

export function checkFile(meta, email) {
  const access = meta.permissions ?? []
  if (meta.name !== 'Roughcut-Dot.txt' || meta.mimeType !== 'text/plain' || meta.trashed ||
      !meta.capabilities?.canEdit || access.length !== 2 || !access.every(p => p.type === 'user') ||
      !access.some(p => p.role === 'owner') ||
      !access.some(p => p.role === 'writer' && p.emailAddress === email))
    throw Error('Unexpected Drive file or sharing settings')
}

export async function sync(env) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  const account = JSON.parse(env.DRIVE_SERVICE_ACCOUNT)
  const id = env.DRIVE_FILE_ID
  if (!/^[\w-]+$/.test(id || '') || !['true', 'false'].includes(env.VERIFY_ONLY) ||
      (env.VERIFY_ONLY === 'true' && !env.GITHUB_RUN_ID)) throw Error('Invalid configuration')
  const [state] = await (await request('Tracker', stateURL, {
    headers: { apikey: key, Authorization: 'Bearer ' + key }
  })).json()
  const url = 'https://www.googleapis.com/drive/v3/files/' + id
  const headers = { Authorization: 'Bearer ' + await googleToken(account) }
  const fields = 'name,mimeType,trashed,capabilities(canEdit),permissions(type,role,emailAddress)'
  const metadata = await request('Drive metadata', url + '?fields=' + fields, { headers })
  checkFile(await metadata.json(), account.client_email)
  const read = () => request('Drive read', url + '?alt=media', { headers })
  const original = await read()
  const previous = await original.json()
  const next = reportFor(state, previous, Date.now(), env.VERIFY_ONLY === 'true' && env.GITHUB_RUN_ID)
  if (next === previous) return
  const etag = original.headers.get('etag')
  await request('Drive write', 'https://www.googleapis.com/upload/drive/v3/files/' + id + '?uploadType=media', {
    method: 'PATCH', headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8',
      ...(etag ? { 'If-Match': etag } : {}) }, body: JSON.stringify(next)
  })
  if (!isDeepStrictEqual(await (await read()).json(), next)) throw Error('Drive read-back mismatch')
}

if (import.meta.main) {
  sync(process.env).then(() => console.log('Private report checked')).catch(error => {
    // Never print data from the report, input JSON, or authentication responses.
    console.error(/^(OAuth|Tracker|Drive [a-z]+) HTTP \d+$/.test(error.message)
      ? error.message : 'Private report check failed')
    process.exitCode = 1
  })
}
