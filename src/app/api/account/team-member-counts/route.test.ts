import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getCurrentAccount: vi.fn() }));
vi.mock("@/lib/auth/account", () => ({
  getCurrentAccount: h.getCurrentAccount,
  toErrorResponse: () => Response.json({ error: "x" }, { status: 500 }),
}));

import { GET } from "./route";

// The real columns (043_teams.sql). Filtering on any other one is an error,
// as it is in Postgres.
const COLUMNS: Record<string, string[]> = {
  teams: ["id", "account_id"],
  team_members: ["team_id", "user_id"],
};
type Row = Record<string, string>;

function db(tables: Record<string, Row[]>) {
  return {
    from: (table: string) => {
      let rows = tables[table];
      let error: { message: string } | null = null;
      const keep = (column: string, values: string[]) => {
        if (!COLUMNS[table].includes(column)) error = { message: `column "${column}" does not exist` };
        rows = rows.filter((r) => values.includes(r[column]));
        return query;
      };
      const query = {
        select: () => query,
        limit: () => query,
        eq: (c: string, v: string) => keep(c, [v]),
        in: keep,
        then: (done: (r: unknown) => unknown) => done(error ? { data: null, error } : { data: rows, error: null }),
      };
      return query;
    },
  };
}

const get = async (tables: Record<string, Row[]>) => {
  h.getCurrentAccount.mockResolvedValue({ accountId: "mine", supabase: db(tables) });
  const res = await GET();
  return { status: res.status, body: await res.json() };
};

describe("GET /api/account/team-member-counts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("counts the members of this workspace's teams only", async () => {
    const out = await get({
      teams: [
        { id: "a", account_id: "mine" },
        { id: "b", account_id: "mine" },
        { id: "z", account_id: "other" },
      ],
      team_members: [
        { team_id: "a", user_id: "1" },
        { team_id: "a", user_id: "2" },
        { team_id: "b", user_id: "1" },
        { team_id: "z", user_id: "9" },
      ],
    });
    expect(out).toEqual({ status: 200, body: { counts: { a: 2, b: 1 } } });
  });

  it("answers with nothing when there are no teams", async () => {
    expect(await get({ teams: [], team_members: [] })).toEqual({ status: 200, body: { counts: {} } });
  });
});
