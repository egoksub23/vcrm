// The Claude Desktop extension (.mcpb) handed out from a channel's Agents
// dialog. It is a few lines that pass MCP messages between Claude Desktop (on
// stdin/stdout) and this site, adding the key, which stays on that computer.
// No dependencies. The site's address is written in, not a setting, so a key
// cannot be pointed anywhere else.

export function extensionManifest() {
  return {
    manifest_version: '0.3',
    name: 'halo-sembang',
    display_name: 'Halo channel',
    version: '1.0.0',
    description: 'Lets your Claude read and post in one private Halo (Sembang) channel.',
    author: { name: 'Halo' },
    server: {
      type: 'node',
      entry_point: 'server/index.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/index.js'],
        env: { HALO_AGENT_KEY: '${user_config.agent_key}' },
      },
    },
    user_config: {
      agent_key: {
        type: 'string',
        title: 'Agent key',
        description: 'From the channel in Halo: Agents > Create key.',
        required: true,
        sensitive: true,
      },
    },
  }
}

export function extensionServer(endpoint: string): string {
  return `// Halo channel bridge: Claude Desktop (stdin/stdout) <-> Halo (HTTPS).
const ENDPOINT = ${JSON.stringify(endpoint)}
const KEY = (process.env.HALO_AGENT_KEY || '').trim()

const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
const fail = (id, text) => send({ jsonrpc: '2.0', id, error: { code: -32000, message: text } })

async function forward(line) {
  let message
  try { message = JSON.parse(line) } catch { return }
  const wantsAnswer = message.id !== undefined && message.id !== null
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      // never follow a redirect: the key must only reach this address
      redirect: 'error',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + KEY },
      body: line,
      signal: AbortSignal.timeout(60000),
    })
    if (!wantsAnswer) return
    if (!res.ok) {
      return fail(message.id, res.status === 401 ? 'Halo refused the key. Create a new one in the channel (Agents).' : 'Halo answered ' + res.status)
    }
    send(await res.json())
  } catch (err) {
    if (wantsAnswer) fail(message.id, 'Could not reach Halo: ' + (err && err.message))
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, at).trim()
    buffer = buffer.slice(at + 1)
    if (line) forward(line)
  }
})
`
}
