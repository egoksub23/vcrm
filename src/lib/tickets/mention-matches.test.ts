import { describe, expect, it } from 'vitest'

import { mentionMatches } from './mention-matches'

const people = [{ full_name: 'Monica Tan' }, { full_name: 'Alex Lee' }]
const teams = [
  { name: 'Money team', memberCount: 2 },
  { name: 'Empty Mondays', memberCount: 0 },
]
const agents = [{ name: 'Monica' }, { name: 'Maya' }]

describe('what the @ list offers', () => {
  it('offers agents whose name matches, whatever the case, beside people and teams', () => {
    const got = mentionMatches('mon', people, teams, agents)
    expect(got.agents.map((a) => a.name)).toEqual(['Monica'])
    expect(got.people.map((p) => p.full_name)).toEqual(['Monica Tan'])
    expect(got.teams.map((t) => t.name)).toEqual(['Money team'])
  })

  it('offers every agent as soon as @ is typed', () => {
    expect(mentionMatches('', people, undefined, agents).agents).toHaveLength(2)
  })

  it('offers nothing when no @ is being typed', () => {
    expect(mentionMatches(null, people, teams, agents)).toEqual({ people: [], teams: [], agents: [] })
  })

  it('offers people and teams as before where there are no agents', () => {
    const got = mentionMatches('a', people, teams, undefined)
    expect(got.agents).toEqual([])
    expect(got.people).toHaveLength(2)
    expect(got.teams.map((t) => t.name)).toEqual(['Money team'])
  })
})
