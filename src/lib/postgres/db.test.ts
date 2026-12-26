// The shape rpc() gives back: a list for a function that returns a set, whether
// it found none, one or many rows, and one value or object otherwise.
//
// The first part always runs. The second needs a real PostgreSQL (it creates and
// drops its own pgr_test_* objects):
//   PG_TEST_URL=postgres://user@127.0.0.1:5432/scratch npx vitest run src/lib/postgres
import type { Sql } from 'postgres'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PgDb } from './db'

function fakeDb(shape: { set: boolean; composite: boolean; void: boolean; rowColumns?: string[] } | null, rows: unknown[]) {
  const lookups: unknown[][] = []
  const sql = {
    unsafe: async (text: string, params: unknown[]) => {
      if (!text.includes('pg_proc')) return rows
      lookups.push(params)
      return shape ? [shape] : []
    },
  } as unknown as Sql
  return { db: new PgDb(sql), lookups }
}

describe('rpc: result shape', () => {
  it('keeps a list of one a list', async () => {
    const { db } = fakeDb({ set: true, composite: true, void: false }, [{ id: 1, name: 'a' }])
    expect(await db.rpc('f')).toEqual({ data: [{ id: 1, name: 'a' }], error: null })
  })

  it('reads the catalogue once per function and argument names', async () => {
    const { db, lookups } = fakeDb({ set: false, composite: false, void: false }, [{ f: 5 }])
    await db.rpc('f', { p_b: 1, p_a: 2 })
    expect((await db.rpc('f', { p_a: 3, p_b: 4 })).data).toBe(5)
    await db.rpc('f', { p_a: 3 })
    expect(lookups).toEqual([['f', ['p_a', 'p_b']], ['f', ['p_a']]])
  })

  it('asks again after a function was missing', async () => {
    const { db, lookups } = fakeDb(null, [])
    await db.rpc('f')
    await db.rpc('f')
    expect(lookups).toHaveLength(2)
  })
})

const url = process.env.PG_TEST_URL
describe.skipIf(!url)('rpc: real database', () => {
  let sql: ReturnType<typeof postgres>
  let db: PgDb
  const drop = `DROP TABLE IF EXISTS pgr_test_items CASCADE;
    DO $$ DECLARE f regprocedure; BEGIN
      FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE proname LIKE 'pgr\\_test\\_%' LOOP
        EXECUTE 'DROP FUNCTION ' || f;
      END LOOP;
    END $$;`

  beforeAll(async () => {
    sql = postgres(url!, { max: 2, onnotice: () => {} })
    db = new PgDb(sql)
    await sql.unsafe(`${drop}
      CREATE TABLE pgr_test_items (id int PRIMARY KEY, name text);
      INSERT INTO pgr_test_items VALUES (1, 'a'), (2, 'b');
      CREATE FUNCTION pgr_test_table(p_max int) RETURNS TABLE (id int, name text) LANGUAGE sql AS
        'SELECT i.id, i.name FROM pgr_test_items i WHERE i.id <= p_max ORDER BY 1';
      CREATE FUNCTION pgr_test_setof_row(p_max int) RETURNS SETOF pgr_test_items LANGUAGE sql AS
        'SELECT * FROM pgr_test_items i WHERE i.id <= p_max ORDER BY 1';
      CREATE FUNCTION pgr_test_setof_value(p_max int) RETURNS SETOF int LANGUAGE sql AS
        'SELECT i.id FROM pgr_test_items i WHERE i.id <= p_max ORDER BY 1';
      CREATE FUNCTION pgr_test_one_column(p_max int) RETURNS TABLE (recovered int) LANGUAGE sql AS
        'SELECT i.id FROM pgr_test_items i WHERE i.id <= p_max ORDER BY 1';
      CREATE FUNCTION pgr_test_row_column() RETURNS TABLE (item pgr_test_items, total bigint) LANGUAGE sql AS
        'SELECT i, count(*) OVER () FROM pgr_test_items i ORDER BY i.id';
      CREATE FUNCTION pgr_test_row() RETURNS pgr_test_items LANGUAGE sql AS 'SELECT * FROM pgr_test_items WHERE id = 1';
      CREATE FUNCTION pgr_test_out(OUT a int, OUT b text) LANGUAGE sql AS $f$ SELECT 1, 'x'::text $f$;
      CREATE FUNCTION pgr_test_value(p_n int) RETURNS int LANGUAGE sql AS 'SELECT p_n';
      CREATE FUNCTION pgr_test_json(p_v jsonb) RETURNS jsonb LANGUAGE sql AS 'SELECT p_v';
      CREATE FUNCTION pgr_test_array() RETURNS int[] LANGUAGE sql AS 'SELECT ARRAY[7]';
      CREATE FUNCTION pgr_test_void() RETURNS void LANGUAGE sql AS '';
      CREATE FUNCTION pgr_test_overload(p_a int) RETURNS int LANGUAGE sql AS 'SELECT p_a';
      CREATE FUNCTION pgr_test_overload(p_a int, p_b int) RETURNS SETOF int LANGUAGE sql AS 'SELECT p_a + p_b';`)
  })
  afterAll(async () => {
    await sql.unsafe(drop)
    await sql.end()
  })

  const a = { id: 1, name: 'a' }
  const b = { id: 2, name: 'b' }
  it.each([
    ['pgr_test_table', [[], [a], [a, b]]],
    ['pgr_test_setof_row', [[], [a], [a, b]]],
    ['pgr_test_setof_value', [[], [1], [1, 2]]],
    ['pgr_test_one_column', [[], [{ recovered: 1 }], [{ recovered: 1 }, { recovered: 2 }]]],
  ])('%s: a list for 0, 1 and 2 rows', async (fn, expected) => {
    for (const [n, data] of expected.entries()) {
      expect(await db.rpc(fn, { p_max: n })).toEqual({ data, error: null })
    }
  })

  it('gives a column that holds a whole row as an object, not as text', async () => {
    const { data } = await db.rpc('pgr_test_row_column')
    expect(data).toEqual([{ item: a, total: '2' }, { item: b, total: '2' }])
  })

  it('gives one object for a single row, even of one table row or OUT columns', async () => {
    expect((await db.rpc('pgr_test_row')).data).toEqual(a)
    expect((await db.rpc('pgr_test_out')).data).toEqual({ a: 1, b: 'x' })
  })

  it('gives the bare value for a scalar, JSON or array function, and null for nothing', async () => {
    expect((await db.rpc('pgr_test_value', { p_n: 0 })).data).toBe(0)
    expect((await db.rpc('pgr_test_value', { p_n: null })).data).toBeNull()
    expect((await db.rpc('pgr_test_json', { p_v: { x: 1 } })).data).toEqual({ x: 1 })
    expect((await db.rpc('pgr_test_json', { p_v: [{ x: 1 }] })).data).toEqual([{ x: 1 }])
    expect((await db.rpc('pgr_test_array')).data).toEqual([7])
    expect(await db.rpc('pgr_test_void')).toEqual({ data: null, error: null })
  })

  it('tells functions of the same name apart by their arguments', async () => {
    expect((await db.rpc('pgr_test_overload', { p_a: 1 })).data).toBe(1)
    expect((await db.rpc('pgr_test_overload', { p_a: 1, p_b: 2 })).data).toEqual([3])
  })

  it("reports PostgreSQL's own error for a missing function", async () => {
    expect(await db.rpc('pgr_test_missing')).toMatchObject({ data: null, error: { code: '42883' } })
  })
})
