import { Buffer } from 'node:buffer'
import { sign } from 'node:crypto'

const repo = 'Roughcut_tracker_dev'
const path = '/repos/lthfilmstudio/' + repo

function appJWT(env) {
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' +
    encode({ iat: now - 60, exp: now + 540, iss: env.APP_ID })
  return unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), env.APP_KEY).toString('base64url')
}

async function github(route, token, body) {
  const response = await fetch('https://api.github.com' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'User-Agent': 'LTH-Roughcut-Daily', Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'manual'
  })
  if (!response.ok) throw Error('GitHub ' + route.split('/').pop() + ' HTTP ' + response.status)
  return response
}

export default {
  async scheduled(controller, env) {
    // A temporary test trigger can only dispatch the verification workflow.
    const verify = controller.cron !== '38 15 * * *'
    if (verify && !(Date.now() < Number(env.VERIFY_UNTIL))) return
    const jwt = appJWT(env)
    const install = await (await github(path + '/installation', jwt)).json()
    if (install.repository_selection !== 'selected') throw Error('Expected selected repositories')
    const auth = await github('/app/installations/' + install.id + '/access_tokens', jwt, {
      repositories: [repo], permissions: { actions: 'write' }
    })
    const { token } = await auth.json()
    await github(path + '/actions/workflows/daily-summary.yml/dispatches', token, {
      ref: 'main', inputs: { verify_only: verify }
    })
  }
}
