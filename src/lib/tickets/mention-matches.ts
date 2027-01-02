/** What the @ list offers for the text typed after "@" (null: no list). */
export function mentionMatches<P extends { full_name: string }, T extends { name: string; memberCount: number }, A extends { name: string }>(
  query: string | null,
  people: P[],
  teams: T[] | undefined,
  agents: A[] | undefined,
): { people: P[]; teams: T[]; agents: A[] } {
  if (query === null) return { people: [], teams: [], agents: [] }
  const q = query.toLowerCase()
  const named = (name: string) => name.toLowerCase().includes(q)
  return {
    people: people.filter((p) => named(p.full_name)).slice(0, 6),
    teams: (teams ?? []).filter((t) => t.memberCount > 0 && named(t.name)).slice(0, 4),
    agents: (agents ?? []).filter((a) => named(a.name)).slice(0, 6),
  }
}
