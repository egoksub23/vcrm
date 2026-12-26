// PgDb — the postgres.js equivalent of the Supabase JS client.
//
// Exposes .from(table) and .rpc(fn, args) with the same { data, error } shape
// Supabase uses so call sites are unchanged. rpc() gives a list for a function
// that returns a set (none, one or many rows) and a single value otherwise.
//
// For user queries (userId provided) each operation runs inside a short
// BEGIN/SET LOCAL role='authenticated'/SET LOCAL "request.jwt.claims"=/COMMIT
// transaction so PostgreSQL's RLS policies see the right auth.uid().
// For admin queries (userId null) the operation runs on the pool user directly
// with no role switching, bypassing RLS exactly as the service-role key did.

import type { Sql } from 'postgres'
import { getPool } from './client'
import { PgQueryBuilder } from './builder'

/** What a function returns, as declared in the catalogue. */
interface RpcShape {
  /** RETURNS SETOF / TABLE: the caller gets a list, however many rows came back. */
  set: boolean
  /** Rows have named columns (a table row, or TABLE / OUT columns), even if only one. */
  composite: boolean
  void: boolean
  /** Columns that each hold a whole table row; the driver would hand those back as raw text. */
  rowColumns: string[]
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`

const _rpcShapes = new WeakMap<Sql, Map<string, RpcShape>>()

/**
 * Read once per function and argument names, then remembered while the process
 * lives: the number of rows cannot tell a list of one from a single value.
 */
async function lookupRpcShape(sql: Sql, fn: string, argNames: string[]): Promise<RpcShape | null> {
  let shapes = _rpcShapes.get(sql)
  if (!shapes) _rpcShapes.set(sql, (shapes = new Map()))
  // rpc() writes argument names unquoted, so PostgreSQL reads them in lower case.
  const names = argNames.map((n) => n.toLowerCase()).sort()
  const key = JSON.stringify([fn, names])
  const known = shapes.get(key)
  if (known) return known

  // Of several functions with this name, the one these arguments call: it knows
  // them all, needs no others, and leaves the fewest to their defaults.
  const [shape] = await sql.unsafe<RpcShape[]>(
    `SELECT p.proretset AS "set",
            (t.typtype = 'c' OR COALESCE(p.proargmodes && '{o,b,t}'::"char"[], false)) AS "composite",
            p.prorettype = 'void'::regtype AS "void",
            ARRAY(SELECT a.name
                  FROM unnest(p.proallargtypes, p.proargmodes, p.proargnames) a(type, mode, name)
                  JOIN pg_type ct ON ct.oid = a.type
                  WHERE a.mode IN ('o', 'b', 't') AND ct.typtype = 'c') AS "rowColumns"
     FROM pg_proc p
     JOIN pg_type t ON t.oid = p.prorettype
     WHERE p.proname = $1
       AND pg_function_is_visible(p.oid)
       AND COALESCE(p.proargnames, '{}') @> $2::text[]
       AND cardinality($2::text[]) BETWEEN p.pronargs - p.pronargdefaults AND p.pronargs
     ORDER BY p.pronargs
     LIMIT 1`,
    [fn, names],
  )
  // Not remembered when missing: a migration may add it while the app runs.
  if (!shape) return null
  shapes.set(key, shape)
  return shape
}

/** The result as the Supabase client gave it: a list for a set, else one value or object. */
function shapeRpcRows(rows: Record<string, unknown>[], shape: RpcShape | null): unknown {
  // The call itself fails when the function does not exist, so this is unexpected.
  if (!shape) throw new Error('[PgDb] could not read what the function returns')
  if (shape.void) return null
  const values = shape.composite ? [...rows] : rows.map((row) => Object.values(row)[0])
  return shape.set ? values : (values[0] ?? null)
}

export class PgDb {
  readonly sql: Sql
  readonly schema: string
  readonly userId: string | null

  constructor(sql: Sql, schema = 'public', userId: string | null = null) {
    this.sql = sql
    this.schema = schema
    this.userId = userId
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from<T = any>(table: string): PgQueryBuilder<T> {
    return new PgQueryBuilder<T>(this.sql, this.schema, table, this.userId)
  }

  async rpc<T = unknown>(
    fn: string,
    args?: Record<string, unknown>,
    _opts?: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean },
  ): Promise<{ data: T | null; error: { message: string; code?: string } | null; count?: number | null }> {
    try {
      const entries = Object.entries(args ?? {})
      const params: unknown[] = entries.map(([, v]) => v)
      const shape = await lookupRpcShape(this.sql, fn, entries.map(([name]) => name))

      // The JSON copy follows `r.*` under the same name, so it is the one kept.
      const asJson = (shape?.rowColumns ?? []).map((c) => `, to_jsonb(r.${ident(c)}) AS ${ident(c)}`).join('')
      const namedParts = entries.map(([name], i) => `${name} := $${i + 1}`).join(', ')
      const call = `${ident(fn)}(${namedParts})`
      const query = asJson ? `SELECT r.*${asJson} FROM ${call} AS r` : `SELECT * FROM ${call}`

      let rows: Record<string, unknown>[]

      if (this.userId) {
        const claims = JSON.stringify({ sub: this.userId, role: 'authenticated' })
        rows = await this.sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL role = 'authenticated'`)
          await tx.unsafe(`SET LOCAL "request.jwt.claims" = '${claims.replace(/'/g, "''")}'`)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return tx.unsafe<Record<string, unknown>[]>(query, params as any[])
        })
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        rows = await this.sql.unsafe<Record<string, unknown>[]>(query, params as any[])
      }

      return { data: shapeRpcRows(rows, shape) as T, error: null }
    } catch (err) {
      return {
        data: null,
        error: {
          message: err instanceof Error ? err.message : String(err),
          code: (err as { code?: string }).code,
        },
      }
    }
  }

  // Guard against accidental direct access; appStorage() wraps storage already.
  get storage(): never {
    throw new Error('[PgDb] .storage is not available — use appStorage() from @/lib/storage/provider')
  }

  get auth(): never {
    throw new Error('[PgDb] .auth is not available — use auth() from @/auth')
  }
}

export function createPgDb(userId: string | null): PgDb {
  return new PgDb(getPool(), 'public', userId)
}

export function createAdminPgDb(): PgDb {
  return new PgDb(getPool(), 'public', null)
}

