// Which signed link a media player should use: the one it already has, unless that
// one is for another file or is close to expiring (links live for an hour).

const ADOPT_AFTER_SECONDS = 45 * 60

function parts(url: string): { path: string; exp: number } {
  const [path, query = ''] = url.split('?')
  return { path: path!, exp: Number(new URLSearchParams(query).get('exp') ?? NaN) }
}

export function nextMediaSrc(held: string, latest: string): string {
  const a = parts(held)
  const b = parts(latest)
  if (a.path !== b.path || !Number.isFinite(a.exp) || !Number.isFinite(b.exp)) return latest
  return b.exp - a.exp > ADOPT_AFTER_SECONDS ? latest : held
}
