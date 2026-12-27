// @vitest-environment node
// The file route and the filesystem provider's signed links, together and against real files on disk:
// a link made by createSignedUrl is handed to the route exactly as a browser or Meta would send it.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/storage/provider')

const auth = vi.hoisted(() => vi.fn())
vi.mock('@/auth', () => ({ auth }))

const tables = vi.hoisted(() => ({
  profiles: [] as Record<string, unknown>[],
  user_account_memberships: [] as Record<string, unknown>[],
  accounts: [] as Record<string, unknown>[],
  account_platform: [] as Record<string, unknown>[],
}))
vi.mock('@/lib/postgres/db', () => {
  const db = () => ({
    from(table: keyof typeof tables) {
      const filters: [string, unknown][] = []
      const q = {
        select: () => q,
        eq: (column: string, value: unknown) => {
          filters.push([column, value])
          return q
        },
        maybeSingle: async () => ({
          data: tables[table].find((row) => filters.every(([c, v]) => row[c] === v)) ?? null,
          error: null,
        }),
      }
      return q
    },
  })
  return { createAdminPgDb: db, createPgDb: db }
})

import { appStorage } from '@/lib/storage/provider'
import { GET } from './route'

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const USER_A = 'aaaaaaaa-1111-4000-8000-000000000001'
const COLLEAGUE_A = 'aaaaaaaa-1111-4000-8000-000000000003'
const USER_B = 'bbbbbbbb-1111-4000-8000-000000000002'
const ORIGIN = 'https://halo.test'
const OWN = `account-${A}/inbound/photo.png`
const FOREIGN = `account-${B}/inbound/photo.png`

let root: string
const ENV = ['STORAGE_PROVIDER', 'STORAGE_FILEPATH', 'STORAGE_PUBLIC_URL', 'STORAGE_SIGNING_SECRET', 'AUTH_SECRET'] as const
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))

function put(relative: string, text = relative) {
  const full = path.join(root, 'store', relative)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, text)
}

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'halo-fs-'))
  put(`chat-media/${OWN}`)
  put(`chat-media/${FOREIGN}`)
  put(`chat-media/account-${A}/note & plan #1.txt`)
  put('chat-media/loose.txt')
  put(`flow-media/${USER_A}/old.png`)
  put(`flow-media/${COLLEAGUE_A}/old.png`)
  put(`flow-media/${USER_B}/old.png`)
  put(`avatars/account-${B}/me.png`)
  put(`share/account-${B}/x.png`)
  put(`mystery/account-${A}/x.png`)
  for (const b of ['sembang-files', 'compliance-files', 'sign-documents', 'share-files']) put(`${b}/${OWN}`)
  writeFileSync(path.join(root, 'outside.txt'), 'outside')
})
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

beforeEach(() => {
  process.env.STORAGE_PROVIDER = 'filesystem'
  process.env.STORAGE_FILEPATH = path.join(root, 'store')
  process.env.STORAGE_PUBLIC_URL = ORIGIN
  process.env.AUTH_SECRET = 'dummy-secret-for-tests-only-0123456789'
  delete process.env.STORAGE_SIGNING_SECRET
  tables.profiles = [
    { user_id: USER_A, account_id: A, account_role: 'agent' },
    { user_id: COLLEAGUE_A, account_id: A, account_role: 'agent' },
    { user_id: USER_B, account_id: B, account_role: 'agent' },
  ]
  tables.user_account_memberships = []
  tables.accounts = [{ id: A, name: 'A' }, { id: B, name: 'B' }]
  tables.account_platform = []
  signedOut()
})

const signedOut = () => auth.mockResolvedValue(null)
const signedInAs = (id: string, active: string | null, extra: Record<string, unknown> = {}) =>
  auth.mockResolvedValue({ user: { id, active_account_id: active, ...extra } })

/** Ask the route for a URL the way Next does: decoded path segments, query kept. */
function open(url: string) {
  const u = new URL(url, ORIGIN)
  const fspath = u.pathname.replace('/api/fs/', '').split('/').map(decodeURIComponent)
  return GET(new Request(u), { params: Promise.resolve({ fspath }) })
}
const openPath = (...fspath: string[]) =>
  GET(new Request(`${ORIGIN}/api/fs/x`), { params: Promise.resolve({ fspath }) })
const plain = (bucket: string, p: string) => `${ORIGIN}/api/fs/${bucket}/${p}`
async function sign(bucket: string, p: string, ttl = 600): Promise<string> {
  const { data, error } = await appStorage().from(bucket).createSignedUrl(p, ttl)
  expect(error).toBeNull()
  return data!.signedUrl
}

describe('opening a stored address while signed in', () => {
  it("opens a file of the person's current workspace", async () => {
    signedInAs(USER_A, A)
    const res = await open(plain('chat-media', OWN))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(await res.text()).toBe(`chat-media/${OWN}`)
  })

  it("refuses another workspace's file", async () => {
    signedInAs(USER_A, A)
    expect((await open(plain('chat-media', FOREIGN))).status).toBe(403)
  })

  it('refuses someone who is not signed in, or still owes the second step', async () => {
    expect((await open(plain('chat-media', OWN))).status).toBe(401)
    signedInAs(USER_A, A, { mfaPending: true })
    expect((await open(plain('chat-media', OWN))).status).toBe(401)
  })

  it('follows the workspace the person switched to, not their home one', async () => {
    tables.user_account_memberships = [{ user_id: USER_A, account_id: B, role: 'agent' }]
    signedInAs(USER_A, B, { accounts: [{ id: A }, { id: B }] })
    expect((await open(plain('chat-media', FOREIGN))).status).toBe(200)
    expect((await open(plain('chat-media', OWN))).status).toBe(403)
  })

  it('refuses a workspace the person has been removed from, and a suspended one', async () => {
    signedInAs(USER_A, B, { accounts: [{ id: A }, { id: B }] })
    expect((await open(plain('chat-media', FOREIGN))).status).toBe(403)
    signedInAs(USER_A, A)
    tables.account_platform = [{ account_id: A, status: 'suspended' }]
    expect((await open(plain('chat-media', OWN))).status).toBe(403)
  })

  it('opens an old flow file kept under a person of the same workspace only', async () => {
    signedInAs(USER_A, A)
    expect((await open(plain('flow-media', `${USER_A}/old.png`))).status).toBe(200)
    expect((await open(plain('flow-media', `${COLLEAGUE_A}/old.png`))).status).toBe(200)
    expect((await open(plain('flow-media', `${USER_B}/old.png`))).status).toBe(403)
  })

  it('refuses files outside any workspace folder and buckets it does not know', async () => {
    signedInAs(USER_A, A)
    expect((await open(plain('chat-media', 'loose.txt'))).status).toBe(403)
    expect((await open(plain('mystery', `account-${A}/x.png`))).status).toBe(403)
  })

  it.each(['sembang-files', 'compliance-files', 'sign-documents', 'share-files'])(
    'opens %s through a signed link only, even for the same workspace',
    async (bucket) => {
      signedInAs(USER_A, A)
      expect((await open(plain(bucket, OWN))).status).toBe(403)
      expect((await open(await sign(bucket, OWN))).status).toBe(200)
    },
  )
})

describe('public files', () => {
  it('serves a profile picture to anyone, and nothing else', async () => {
    expect((await open(plain('avatars', `account-${B}/me.png`))).status).toBe(200)
    expect((await open(plain('share', `account-${B}/x.png`))).status).toBe(401)
  })
})

describe('signed links', () => {
  it('open without a login', async () => {
    const res = await open(await sign('chat-media', OWN))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(`chat-media/${OWN}`)
  })

  it('work for a file name with spaces and symbols', async () => {
    expect((await open(await sign('chat-media', `account-${A}/note & plan #1.txt`))).status).toBe(200)
  })

  it('come one per path from createSignedUrls', async () => {
    const { data } = await appStorage().from('chat-media').createSignedUrls([OWN, FOREIGN], 60)
    expect(data!.map((d) => d.path)).toEqual([OWN, FOREIGN])
    for (const d of data!) expect((await open(d.signedUrl)).status).toBe(200)
  })

  it('stop working when they expire, even for a signed-in member', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') })
    try {
      const link = await sign('chat-media', OWN, 60)
      vi.setSystemTime(new Date('2026-01-01T00:00:59Z'))
      const res = await open(link)
      expect(res.status).toBe(200)
      // Nor may a browser keep the bytes past the link's life.
      expect(res.headers.get('cache-control')).toBe('private, max-age=1')
      vi.setSystemTime(new Date('2026-01-01T00:01:00Z'))
      expect((await open(link)).status).toBe(403)
      signedInAs(USER_A, A)
      expect((await open(link)).status).toBe(403)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuse any change to the file, bucket, expiry or signature', async () => {
    const link = await sign('chat-media', OWN)
    const edit = (f: (u: URL) => void) => {
      const u = new URL(link)
      f(u)
      return open(u.toString())
    }
    expect((await edit((u) => { u.pathname = u.pathname.replace(A, B) })).status).toBe(403)
    expect((await edit((u) => { u.pathname = u.pathname.replace('chat-media', 'sembang-files') })).status).toBe(403)
    expect((await edit((u) => u.searchParams.set('exp', '9999999999'))).status).toBe(403)
    expect((await edit((u) => u.searchParams.set('sig', 'A'.repeat(43)))).status).toBe(403)
    expect((await edit((u) => u.searchParams.set('sig', ''))).status).toBe(403)
    expect((await edit((u) => u.searchParams.delete('exp'))).status).toBe(403)
    expect((await edit((u) => u.searchParams.delete('sig'))).status).toBe(403)
  })

  it('refuse a link made with a different secret, and are never made without one', async () => {
    const link = await sign('chat-media', OWN)
    process.env.STORAGE_SIGNING_SECRET = 'another-dummy-secret-for-tests-only'
    expect((await open(link)).status).toBe(403)
    delete process.env.STORAGE_SIGNING_SECRET
    delete process.env.AUTH_SECRET
    expect((await open(link)).status).toBe(403)
    const { data, error } = await appStorage().from('chat-media').createSignedUrl(OWN, 60)
    expect(data).toBeNull()
    expect(error).not.toBeNull()
  })

  it('are never made for a path that climbs out, or for no lifetime', async () => {
    const bucket = appStorage().from('chat-media')
    for (const p of [`account-${A}/../account-${B}/x.png`, '../outside.txt', '', '/etc/passwd']) {
      expect((await bucket.createSignedUrl(p, 60)).data).toBeNull()
    }
    for (const ttl of [0, -5, Number.NaN]) expect((await bucket.createSignedUrl(OWN, ttl)).data).toBeNull()
  })
})

describe('partial requests (video and audio seeking)', () => {
  const body = `chat-media/${OWN}`
  async function ranged(range: string, init: RequestInit = {}) {
    signedInAs(USER_A, A)
    const fspath = ['chat-media', ...OWN.split('/')]
    const request = new Request(`${ORIGIN}/api/fs/x`, { ...init, headers: { range } })
    return GET(request, { params: Promise.resolve({ fspath }) })
  }

  it.each([
    ['bytes=0-4', 0, 4],
    ['bytes=5-', 5, body.length - 1],
    ['bytes=-6', body.length - 6, body.length - 1],
    ['bytes=2-99999', 2, body.length - 1],
  ])('sends %s as a 206', async (range, start, end) => {
    const res = await ranged(range)
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe(`bytes ${start}-${end}/${body.length}`)
    expect(res.headers.get('content-length')).toBe(String(end - start + 1))
    expect(await res.text()).toBe(body.slice(start, end + 1))
  })

  it('answers 416 past the end, and the whole file for a form it does not support', async () => {
    const past = await ranged(`bytes=${body.length}-`)
    expect(past.status).toBe(416)
    expect(past.headers.get('content-range')).toBe(`bytes */${body.length}`)
    for (const range of ['bytes=0-1,3-4', 'bytes=4-2', 'items=0-1']) {
      const res = await ranged(range)
      expect(res.status).toBe(200)
      expect(await res.text()).toBe(body)
    }
  })

  it('says it accepts ranges, and sends no body for HEAD', async () => {
    signedInAs(USER_A, A)
    const res = await open(plain('chat-media', OWN))
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    const head = await ranged('bytes=0-3', { method: 'HEAD' })
    expect(head.body).toBeNull()
    expect(head.headers.get('content-length')).toBe('4')
  })

  it('still refuses another workspace', async () => {
    signedInAs(USER_B, B)
    const res = await GET(new Request(`${ORIGIN}/api/fs/x`, { headers: { range: 'bytes=0-1' } }), {
      params: Promise.resolve({ fspath: ['chat-media', ...OWN.split('/')] }),
    })
    expect(res.status).toBe(403)
  })

  it('tells a WebM video from a WebM voice note', async () => {
    put(`chat-media/account-${A}/clip.webm`, 'header V_VP9 A_OPUS')
    put(`chat-media/account-${A}/voice.webm`, 'header A_OPUS')
    signedInAs(USER_A, A)
    const type = async (name: string) =>
      (await open(plain('chat-media', `account-${A}/${name}`))).headers.get('content-type')
    expect(await type('clip.webm')).toBe('video/webm')
    expect(await type('voice.webm')).toBe('audio/webm')
  })
})

describe('path traversal', () => {
  it.each([
    ['dots', ['chat-media', `account-${A}`, '..', `account-${B}`, 'inbound', 'photo.png']],
    ['an encoded slash', ['chat-media', `account-${A}`, `../account-${B}/inbound/photo.png`]],
    ['a backslash', ['chat-media', `account-${A}`, `..\\account-${B}\\inbound\\photo.png`]],
    ['the bucket', ['..', 'outside.txt']],
    ['the public bucket', ['avatars', '..', 'chat-media', `account-${B}`, 'inbound', 'photo.png']],
    ['leaving the store', ['avatars', '..', '..', 'outside.txt']],
    ['a null byte', ['chat-media', `account-${A}`, 'a\0.png']],
  ])('refuses %s', async (_name, segments) => {
    signedInAs(USER_A, A)
    const res = await openPath(...segments)
    expect([403, 404]).toContain(res.status)
  })
})
