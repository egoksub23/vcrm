// @vitest-environment node
// Signing and uploading by hand: both must stay inside the workspace the person is in now.
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  getCurrentAccount: vi.fn(),
  createSignedUrls: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => {
  class UnauthorizedError extends Error { status = 401 }
  class ForbiddenError extends Error { status = 403 }
  return {
    UnauthorizedError,
    ForbiddenError,
    getCurrentAccount: h.getCurrentAccount,
    toErrorResponse: (e: { status?: number }) => new Response(null, { status: e.status ?? 500 }),
  }
})
vi.mock('@/lib/postgres/db', () => ({ createAdminPgDb: () => ({}) }))
vi.mock('@/lib/storage/provider', () => ({
  appStorage: () => ({
    from: () => ({
      createSignedUrls: h.createSignedUrls,
      upload: h.upload,
      remove: h.remove,
      getPublicUrl: (p: string) => ({ data: { publicUrl: `https://halo.test/api/fs/b/${p}` } }),
    }),
  }),
}))

import { UnauthorizedError } from '@/lib/auth/account'
import { POST as sign } from './sign/route'
import { DELETE as remove, POST as upload } from './upload/route'

const json = (method: string, body: unknown) =>
  new NextRequest('https://halo.test/x', { method, body: JSON.stringify(body) })
const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  fd.append('file', new File(['x'], 'a.png', { type: 'image/png' }))
  for (const [k, v] of Object.entries(fields)) fd.append(k, v)
  return new NextRequest('https://halo.test/x', { method: 'POST', body: fd })
}

beforeEach(() => {
  h.getCurrentAccount.mockResolvedValue({ accountId: 'mine' })
  h.createSignedUrls.mockImplementation(async (paths: string[]) => ({
    data: paths.map((path) => ({ path, signedUrl: `signed:${path}`, error: null })),
    error: null,
  }))
  h.upload.mockResolvedValue({ error: null })
  h.remove.mockResolvedValue({ error: null })
})

describe('POST /api/media/sign', () => {
  it("signs the workspace's own files and leaves out the rest", async () => {
    const paths = ['account-mine/1.png', 'account-other/1.png', 'account-mine/../account-other/1.png', 7]
    const res = await sign(json('POST', { bucket: 'chat-media', paths, ttl: 60 }))
    expect(await res.json()).toEqual({ urls: { 'account-mine/1.png': 'signed:account-mine/1.png' } })
    expect(h.createSignedUrls).toHaveBeenCalledWith(['account-mine/1.png'], 60)
  })

  it('never signs a bucket with its own rules', async () => {
    for (const bucket of ['compliance-files', 'sign-documents', 'share-files', 'sembang-files', 'unknown']) {
      expect(await (await sign(json('POST', { bucket, paths: ['account-mine/1.png'] }))).json()).toEqual({ urls: {} })
    }
    expect(h.createSignedUrls).not.toHaveBeenCalled()
  })

  it('caps the lifetime a browser may ask for, and refuses nonsense', async () => {
    await sign(json('POST', { bucket: 'chat-media', paths: ['account-mine/1.png'], ttl: 1e9 }))
    expect(h.createSignedUrls).toHaveBeenCalledWith(['account-mine/1.png'], 4 * 3600)
    for (const ttl of [0, -1, 'x']) {
      expect((await sign(json('POST', { bucket: 'chat-media', paths: ['account-mine/1.png'], ttl }))).status).toBe(400)
    }
  })

  it('refuses someone who is not signed in', async () => {
    h.getCurrentAccount.mockRejectedValue(new UnauthorizedError())
    expect((await sign(json('POST', { bucket: 'chat-media', paths: ['account-mine/1.png'] }))).status).toBe(401)
  })
})

describe('/api/media/upload', () => {
  it('stores in the workspace the person is in now', async () => {
    const res = await upload(form({ bucket: 'chat-media', subfolder: 'tickets' }))
    expect(res.status).toBe(200)
    expect(h.upload.mock.calls[0][0]).toMatch(/^account-mine\/tickets\/\d+-a\.png$/)
  })

  it('refuses an unknown bucket and a subfolder that climbs out', async () => {
    expect((await upload(form({ bucket: '..' }))).status).toBe(400)
    expect((await upload(form({ bucket: 'compliance-files' }))).status).toBe(400)
    expect((await upload(form({ bucket: 'chat-media', subfolder: '../account-other' }))).status).toBe(400)
    expect(h.upload).not.toHaveBeenCalled()
  })

  it("deletes only the workspace's own files", async () => {
    expect((await remove(json('DELETE', { bucket: 'chat-media', path: 'account-mine/1.png' }))).status).toBe(204)
    h.remove.mockClear()
    for (const path of ['account-other/1.png', 'account-mine/../account-other/1.png']) {
      expect((await remove(json('DELETE', { bucket: 'chat-media', path }))).status).toBe(403)
    }
    expect(h.remove).not.toHaveBeenCalled()
  })

  it('refuses someone who is not signed in', async () => {
    h.getCurrentAccount.mockRejectedValue(new UnauthorizedError())
    expect((await upload(form({ bucket: 'chat-media' }))).status).toBe(401)
    expect((await remove(json('DELETE', { bucket: 'chat-media', path: 'account-mine/1.png' }))).status).toBe(401)
  })
})
