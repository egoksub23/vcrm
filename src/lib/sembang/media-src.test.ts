import { describe, expect, it } from 'vitest'
import { nextMediaSrc } from './media-src'

const link = (file: string, exp: number) => `/api/fs/sembang-files/${file}?exp=${exp}&sig=x${exp}`

describe('nextMediaSrc', () => {
  it('keeps the link a player already has when the same file is signed again', () => {
    expect(nextMediaSrc(link('a.mp4', 1000), link('a.mp4', 1300))).toBe(link('a.mp4', 1000))
  })
  it('takes the new link once the held one is nearly an hour old', () => {
    expect(nextMediaSrc(link('a.mp4', 1000), link('a.mp4', 4000))).toBe(link('a.mp4', 4000))
  })
  it('takes the new link for another file, or one without an expiry', () => {
    expect(nextMediaSrc(link('a.mp4', 1000), link('b.mp4', 1000))).toBe(link('b.mp4', 1000))
    expect(nextMediaSrc('/x/a.mp4', '/x/a.mp4?v=2')).toBe('/x/a.mp4?v=2')
  })
})
