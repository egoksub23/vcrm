// Joined tables in the query builder: rel(...), rel!inner(...) and filters on them.
//
// The first part checks the SQL and always runs. The second runs it on a real
// PostgreSQL when PG_TEST_URL is set (it creates and drops its own pgb_test_* tables):
//   PG_TEST_URL=postgres://user@127.0.0.1:5432/scratch npx vitest run src/lib/postgres
import type { Sql } from 'postgres'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PgQueryBuilder } from './builder'

function fakeSql(fks: unknown[]) {
  const queries: { text: string; params: unknown[] }[] = []
  const sql = {
    unsafe: async (text: string, params: unknown[]) => {
      if (text.includes('pg_constraint')) return fks
      queries.push({ text, params })
      return []
    },
  } as unknown as Sql
  return { sql, queries }
}

describe('joined filters: SQL', () => {
  it('apply inside the join and never as a bare outer column', async () => {
    const { sql, queries } = fakeSql([{ fkTable: 'm1', fkColumns: ['c_id'], refColumns: ['id'] }])
    await new PgQueryBuilder(sql, 'public', 'm1', null)
      .select('id, c1!inner(account_id)')
      .eq('message_id', 'w')
      .eq('c1.account_id', 'acc')
    const { text, params } = queries[0]
    expect(text).toContain('EXISTS (SELECT 1 FROM "public"."c1" "_e_c1" WHERE "_e_c1"."id" = "_t"."c_id" AND "_e_c1"."account_id" = $')
    expect(text).not.toMatch(/[^"]c1\.account_id/)
    // Every $n has its value, in order.
    expect(params).toHaveLength(new Set(text.match(/\$\d+/g)).size)
    expect(params.filter((v) => v === 'acc')).toHaveLength(2)
  })

  it('refuse to run without the join instead of dropping the filter', async () => {
    const { sql, queries } = fakeSql([])
    const r = await new PgQueryBuilder(sql, 'public', 'm2', null).select('id, c2!inner(id)').eq('c2.account_id', 'acc')
    expect(r.error?.message).toContain('no foreign key between m2 and c2')
    expect(queries).toEqual([])
  })
})

describe('delete', () => {
  it('returns the removed rows when asked, so callers can tell them from "not found"', async () => {
    const { sql, queries } = fakeSql([])
    await new PgQueryBuilder(sql, 'public', 't1', null).delete().eq('id', 'x').select('id, name')
    await new PgQueryBuilder(sql, 'public', 't1', null).delete().eq('id', 'x')
    expect(queries.map((q) => q.text)).toEqual([
      'DELETE FROM "public"."t1" WHERE "id" = $1 RETURNING "id", "name"',
      'DELETE FROM "public"."t1" WHERE "id" = $1',
    ])
  })
})

const url = process.env.PG_TEST_URL
describe.skipIf(!url)('joined filters: real database', () => {
  let sql: ReturnType<typeof postgres>
  const from = (t: string) => new PgQueryBuilder(sql, 'public', `pgb_test_${t}`, null)
  const drop = 'DROP TABLE IF EXISTS pgb_test_signers, pgb_test_docs, pgb_test_tags, pgb_test_msgs, pgb_test_convs CASCADE'

  beforeAll(async () => {
    sql = postgres(url!, { max: 2, onnotice: () => {} })
    await sql.unsafe(`${drop};
      CREATE TABLE pgb_test_convs (id int PRIMARY KEY, account_id text, closed_at timestamptz);
      CREATE TABLE pgb_test_msgs (id int PRIMARY KEY, conv_id int REFERENCES pgb_test_convs(id), message_id text);
      CREATE TABLE pgb_test_tags (conv_id int REFERENCES pgb_test_convs(id), tag_id text);
      CREATE TABLE pgb_test_docs (id int, account_id int, name text, PRIMARY KEY (id, account_id));
      CREATE TABLE pgb_test_signers (id int PRIMARY KEY, account_id int, doc_id int,
        FOREIGN KEY (doc_id, account_id) REFERENCES pgb_test_docs (id, account_id));
      INSERT INTO pgb_test_convs VALUES (1, 'A', NULL), (2, 'B', now()), (3, 'A', NULL);
      INSERT INTO pgb_test_msgs VALUES (10, 1, 'same'), (20, 2, 'same'), (30, NULL, 'orphan');
      INSERT INTO pgb_test_tags VALUES (1, 'vip'), (1, 'new'), (2, 'vip');
      INSERT INTO pgb_test_docs VALUES (7, 1, 'one'), (7, 2, 'two');
      INSERT INTO pgb_test_signers VALUES (1, 1, 7), (2, 2, 7);`)
  })
  afterAll(async () => {
    await sql.unsafe(drop)
    await sql.end()
  })

  it('returns only the rows of the named workspace (delivery updates)', async () => {
    const r = await from('msgs').select('id, pgb_test_convs!inner(account_id)').eq('message_id', 'same').eq('pgb_test_convs.account_id', 'B')
    expect(r).toMatchObject({ error: null, data: [{ id: 20, pgb_test_convs: { account_id: 'B' } }] })
  })

  it('filters by tag through an alias while the other embed keeps every tag', async () => {
    const r = await from('convs')
      .select('id, pgb_test_tags(tag_id), tag_filter:pgb_test_tags!inner(tag_id)')
      .eq('account_id', 'A')
      .in('tag_filter.tag_id', ['vip', 'other'])
      .or('account_id.eq.A,account_id.eq.B')
      .order('id', { ascending: false })
      .range(0, 9)
    expect(r.error).toBeNull()
    expect(r.data).toEqual([
      { id: 1, pgb_test_tags: [{ tag_id: 'vip' }, { tag_id: 'new' }], tag_filter: [{ tag_id: 'vip' }] },
    ])
  })

  it('handles null checks and counts', async () => {
    const r = await from('msgs').select('id, pgb_test_convs!inner(id)', { count: 'exact' }).is('pgb_test_convs.closed_at', null)
    expect(r).toMatchObject({ error: null, count: 1, data: [{ id: 10 }] })
    const n = await from('msgs').select('id, pgb_test_convs!inner(id)').not('pgb_test_convs.closed_at', 'is', null)
    expect(n).toMatchObject({ error: null, data: [{ id: 20 }] })
  })

  it('!inner drops rows without a match; a plain join keeps them', async () => {
    const inner = await from('msgs').select('id, pgb_test_convs!inner(id)').order('id')
    expect((inner.data as { id: number }[]).map((r) => r.id)).toEqual([10, 20])
    const plain = await from('msgs').select('id, pgb_test_convs(id)').eq('pgb_test_convs.account_id', 'A').order('id')
    expect(plain.data).toEqual([
      { id: 10, pgb_test_convs: { id: 1 } },
      { id: 20, pgb_test_convs: null },
      { id: 30, pgb_test_convs: null },
    ])
  })

  it('joins on both columns of a two-column key', async () => {
    const r = await from('signers').select('id, doc:pgb_test_docs!inner(name)').order('id')
    expect(r.data).toEqual([
      { id: 1, doc: { name: 'one' } },
      { id: 2, doc: { name: 'two' } },
    ])
  })
})
