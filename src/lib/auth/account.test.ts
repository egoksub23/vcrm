import { afterEach, describe, expect, it, vi } from "vitest";

import { CAPABILITIES, DEFAULT_CAPABILITIES } from "./capabilities";

// getCurrentAccount resolves the caller's account context. The
// regression this file guards (issue #294): account loading must NOT
// depend on a PostgREST embedded FK join (`accounts!inner`), because a
// stale schema cache makes that embed fail hard and blanks the whole
// context. It must instead read the profile and then the account with
// two plain point queries.

// ------------------------------------------------------------
// Chainable Supabase query-builder mock. Each `.from(table)` hands back
// a thenable builder pre-loaded with the result queued for that table,
// so we can assert which tables were queried and with what filters.
// ------------------------------------------------------------
interface BuilderCall {
  table: string;
  columns?: string;
  eqArgs: [string, unknown][];
}

function makeClient(opts: {
  user: { id: string } | null;
  userErr?: unknown;
  byTable: Record<string, { data: unknown; error: unknown }>;
}) {
  const calls: BuilderCall[] = [];

  const from = (table: string) => {
    const call: BuilderCall = { table, eqArgs: [] };
    calls.push(call);
    const builder = {
      select(columns: string) {
        call.columns = columns;
        return builder;
      },
      eq(col: string, val: unknown) {
        call.eqArgs.push([col, val]);
        return builder;
      },
      maybeSingle() {
        return Promise.resolve(
          opts.byTable[table] ?? { data: null, error: null },
        );
      },
    };
    return builder;
  };

  return {
    calls,
    client: {
      auth: {
        getUser: () =>
          Promise.resolve({
            data: { user: opts.user },
            error: opts.userErr ?? null,
          }),
      },
      from,
    },
  };
}

const createClient = vi.fn();
// The session comes from Auth.js; every query, admin or user-scoped, goes to the fake client.
vi.mock("@/auth", () => ({
  auth: async () => {
    const { data } = await createClient().auth.getUser();
    return data.user ? { user: data.user } : null;
  },
}));
vi.mock("@/lib/postgres/db", () => ({
  createAdminPgDb: () => createClient(),
  createPgDb: () => createClient(),
}));

const { getCurrentAccount, UnauthorizedError, ForbiddenError } = await import(
  "./account"
);

afterEach(() => {
  vi.clearAllMocks();
});

describe("getCurrentAccount", () => {
  it("resolves context via a plain accounts lookup, not an embedded join", async () => {
    const { client, calls } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: {
          data: { account_id: "acct-1", account_role: "owner" },
          error: null,
        },
        accounts: { data: { id: "acct-1", name: "Acme" }, error: null },
      },
    });
    createClient.mockReturnValue(client);

    const ctx = await getCurrentAccount();

    expect(ctx).toMatchObject({
      userId: "user-1",
      accountId: "acct-1",
      role: "owner",
      account: { id: "acct-1", name: "Acme" },
    });

    // Three point queries: profiles by user_id, then accounts and the
    // operator-set platform row, both by account id. None selects an
    // embedded relationship — the regression guard.
    expect(calls.map((c) => c.table)).toEqual([
      "profiles",
      "accounts",
      "account_platform",
    ]);
    expect(calls[0].columns).not.toMatch(/accounts!/);
    expect(calls[0].eqArgs).toEqual([["user_id", "user-1"]]);
    expect(calls[1].columns).not.toMatch(/accounts!/);
    expect(calls[1].eqArgs).toEqual([["id", "acct-1"]]);
    expect(calls[2].eqArgs).toEqual([["account_id", "acct-1"]]);
    // No platform row yet reads as the permissive default.
    expect(ctx.platform).toMatchObject({ status: "active", features: {} });
  });

  it("refuses a member of a suspended account", async () => {
    const { client } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: { data: { account_id: "acct-1", account_role: "owner" }, error: null },
        accounts: { data: { id: "acct-1", name: "Acme" }, error: null },
        account_platform: {
          data: { status: "suspended", plan: "standard", limits: {}, features: {}, suspended_reason: "unpaid" },
          error: null,
        },
      },
    });
    createClient.mockReturnValue(client);

    await expect(getCurrentAccount()).rejects.toThrow(/suspended/i);
  });

  it("reads a missing platform table (migration 132 not applied) as active", async () => {
    const { client } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: { data: { account_id: "acct-1", account_role: "owner" }, error: null },
        accounts: { data: { id: "acct-1", name: "Acme" }, error: null },
        account_platform: { data: null, error: { code: "42P01", message: "relation does not exist" } },
      },
    });
    createClient.mockReturnValue(client);

    const ctx = await getCurrentAccount();
    expect(ctx.platform?.status).toBe("active");
  });

  it("fails closed on any other platform read error", async () => {
    const { client } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: { data: { account_id: "acct-1", account_role: "owner" }, error: null },
        accounts: { data: { id: "acct-1", name: "Acme" }, error: null },
        account_platform: { data: null, error: { code: "XX000", message: "boom" } },
      },
    });
    createClient.mockReturnValue(client);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(getCurrentAccount()).rejects.toThrow(/Could not load account context/);
    } finally {
      err.mockRestore();
    }
  });

  it("drops the capabilities of a feature the operator switched off", async () => {
    const { client } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: { data: { account_id: "acct-1", account_role: "owner" }, error: null },
        accounts: { data: { id: "acct-1", name: "Acme" }, error: null },
        account_platform: {
          data: { status: "active", plan: "standard", limits: {}, features: { incidents: false } },
          error: null,
        },
      },
    });
    createClient.mockReturnValue(client);

    const { loadCapabilities } = await import("./account");
    const ctx = await getCurrentAccount();
    const caps = await loadCapabilities(ctx);
    expect(caps.has("menu.inbox")).toBe(true);
    expect(caps.has("menu.incidents")).toBe(false);
    expect(caps.has("incidents.raise")).toBe(false);
    expect(caps.has("incidents.manage")).toBe(false);
  });

  it("throws UnauthorizedError when there is no session", async () => {
    const { client } = makeClient({ user: null, byTable: {} });
    createClient.mockReturnValue(client);
    await expect(getCurrentAccount()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("maps a profiles query error to 'Could not load account context'", async () => {
    const { client } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: { data: null, error: { code: "PGRST200" } },
      },
    });
    createClient.mockReturnValue(client);
    await expect(getCurrentAccount()).rejects.toThrow(
      "Could not load account context",
    );
  });

  it("maps an accounts query error to 'Could not load account context'", async () => {
    // The exact #294 shape if the embed were still in play, but now on
    // the decoupled accounts lookup: profile resolves, account read errors.
    const { client } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: {
          data: { account_id: "acct-1", account_role: "admin" },
          error: null,
        },
        accounts: { data: null, error: { code: "PGRST200" } },
      },
    });
    createClient.mockReturnValue(client);
    const err = await getCurrentAccount().catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.message).toBe("Could not load account context");
  });

  it("rejects a profile not linked to an account", async () => {
    const { client } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: { data: { account_id: null, account_role: null }, error: null },
      },
    });
    createClient.mockReturnValue(client);
    await expect(getCurrentAccount()).rejects.toThrow(
      "Profile is not linked to an account",
    );
  });

  it("rejects an account_id that resolves to no readable account", async () => {
    const { client } = makeClient({
      user: { id: "user-1" },
      byTable: {
        profiles: {
          data: { account_id: "acct-1", account_role: "viewer" },
          error: null,
        },
        accounts: { data: null, error: null },
      },
    });
    createClient.mockReturnValue(client);
    await expect(getCurrentAccount()).rejects.toThrow(
      "Profile is not linked to an account",
    );
  });
});

// ------------------------------------------------------------
// requireCapability / requireAnyCapability / assertCapability
// (migration 079). The caller's capabilities are the role default plus
// the account's `role_capabilities` overrides, read once per context.
// ------------------------------------------------------------
type OverrideResult = { data: unknown; error: unknown };

function makeCapabilityClient(opts: {
  role: "owner" | "admin" | "agent" | "viewer";
  overrides?: OverrideResult;
  /** What `member_addon_roles` answers (migration 191): rows with the add-on role's capabilities embedded. */
  addons?: OverrideResult;
}) {
  const overridesQueries: [string, unknown][][] = [];
  const addonQueries: [string, unknown][][] = [];

  const from = (table: string) => {
    const eqArgs: [string, unknown][] = [];
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        eqArgs.push([col, val]);
        return builder;
      },
      maybeSingle: () =>
        Promise.resolve(
          table === "profiles"
            ? {
                data: { account_id: "acct-1", account_role: opts.role },
                error: null,
              }
            : { data: { id: "acct-1", name: "Acme" }, error: null },
        ),
      then: (resolve: (v: OverrideResult) => unknown) => {
        if (table === "member_addon_roles") {
          addonQueries.push(eqArgs);
          return resolve(opts.addons ?? { data: [], error: null });
        }
        overridesQueries.push(eqArgs);
        return resolve(opts.overrides ?? { data: [], error: null });
      },
    };
    return builder;
  };

  return {
    overridesQueries,
    addonQueries,
    client: {
      auth: {
        getUser: () =>
          Promise.resolve({ data: { user: { id: "user-1" } }, error: null }),
      },
      from,
    },
  };
}

const {
  requireCapability,
  requireAnyCapability,
  assertCapability,
  loadCapabilities,
} = await import("./account");

describe("requireCapability", () => {
  it("allows a role that holds the capability by default", async () => {
    const { client } = makeCapabilityClient({ role: "agent" });
    createClient.mockReturnValue(client);
    const ctx = await requireCapability("messages.send");
    expect(ctx).toMatchObject({ userId: "user-1", accountId: "acct-1", role: "agent" });
    expect(ctx.capabilities.has("messages.send")).toBe(true);
    expect(ctx.capabilities.has("tags.manage")).toBe(false);
  });

  it("denies with a 403 that names the capability", async () => {
    const { client } = makeCapabilityClient({ role: "viewer" });
    createClient.mockReturnValue(client);
    const err = await requireCapability("messages.send").catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.status).toBe(403);
    expect(err.message).toContain("messages.send");
  });

  it("denies an unknown capability key, even for the owner", async () => {
    const { client } = makeCapabilityClient({ role: "owner" });
    createClient.mockReturnValue(client);
    const err = await requireCapability("not.a.capability").catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.message).toContain("not.a.capability");
  });

  it("gives the owner every capability without reading overrides", async () => {
    const { client, overridesQueries } = makeCapabilityClient({ role: "owner" });
    createClient.mockReturnValue(client);
    const ctx = await requireCapability("roles.manage");
    expect(ctx.capabilities.has("api.manage")).toBe(true);
    expect(overridesQueries).toHaveLength(0);
  });

  it("lets an override revoke a default", async () => {
    const { client, overridesQueries } = makeCapabilityClient({
      role: "admin",
      overrides: {
        data: [{ capability: "channels.manage", granted: false }],
        error: null,
      },
    });
    createClient.mockReturnValue(client);
    await expect(requireCapability("channels.manage")).rejects.toThrow(
      "channels.manage",
    );
    // ...while the rest of the admin defaults are untouched.
    createClient.mockReturnValue(client);
    await expect(requireCapability("tags.manage")).resolves.toBeDefined();
    // Scoped to this account and this role.
    expect(overridesQueries[0]).toEqual([
      ["account_id", "acct-1"],
      ["role", "admin"],
    ]);
  });

  it("lets an override grant a capability the role lacks (above its minimum role)", async () => {
    const { client } = makeCapabilityClient({
      role: "agent",
      overrides: {
        data: [{ capability: "channels.manage", granted: true }],
        error: null,
      },
    });
    createClient.mockReturnValue(client);
    await expect(requireCapability("channels.manage")).resolves.toBeDefined();
  });

  it("fails closed when the overrides cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = makeCapabilityClient({
      role: "admin",
      overrides: { data: null, error: { code: "XX000", message: "boom" } },
    });
    createClient.mockReturnValue(client);
    const err = await requireCapability("tags.manage").catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.message).toBe("Could not load permissions");
  });

  it("falls back to the defaults when the table does not exist yet", async () => {
    for (const code of ["42P01", "PGRST205"]) {
      const { client } = makeCapabilityClient({
        role: "agent",
        overrides: { data: null, error: { code, message: "no table" } },
      });
      createClient.mockReturnValue(client);
      await expect(requireCapability("messages.send")).resolves.toBeDefined();
      createClient.mockReturnValue(client);
      await expect(requireCapability("tags.manage")).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    }
  });

  it("reads the overrides once per context", async () => {
    const { client, overridesQueries } = makeCapabilityClient({ role: "agent" });
    createClient.mockReturnValue(client);
    const ctx = await requireCapability("messages.send");
    expect(overridesQueries).toHaveLength(1);
    await loadCapabilities(ctx);
    await loadCapabilities(ctx);
    expect(overridesQueries).toHaveLength(1);
  });
});

// ------------------------------------------------------------
// Add-on roles (migration 191): a person's base set PLUS the add-ons' capabilities. Add-only, and never above the base tier's floor.
// ------------------------------------------------------------
// capabilities of a switched-off feature are removed from everybody, so a test cannot use them
const FLAGGED_GROUPS = new Set<string>(["kyc", "compliance", "incidents", "sign"]);

const addonRows = (...sets: string[][]) => ({
  data: sets.map((caps) => ({ account_addon_roles: { account_addon_role_capabilities: caps.map((capability) => ({ capability })) } })),
  error: null,
});

describe("add-on roles", () => {
  it("add the capabilities an add-on names to what the base role holds", async () => {
    const { client } = makeCapabilityClient({ role: "agent", addons: addonRows(["tags.manage", "channels.manage"]) });
    createClient.mockReturnValue(client);
    const ctx = await requireCapability("tags.manage");
    expect(ctx.capabilities.has("channels.manage")).toBe(true);
    // the base role's own capabilities are all still there
    expect(ctx.capabilities.has("messages.send")).toBe(true);
    // and an add-on gives nothing it does not name
    expect(ctx.capabilities.has("roles.manage")).toBe(false);
  });

  it("without an add-on the same agent is refused", async () => {
    const { client } = makeCapabilityClient({ role: "agent" });
    createClient.mockReturnValue(client);
    await expect(requireCapability("tags.manage")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("add up: several add-on roles each give theirs", async () => {
    const { client } = makeCapabilityClient({ role: "agent", addons: addonRows(["tags.manage"], ["channels.manage"]) });
    createClient.mockReturnValue(client);
    const ctx = await requireCapability("tags.manage");
    expect(ctx.capabilities.has("channels.manage")).toBe(true);
  });

  it("never remove: an override that switched a capability off for the role still stands unless an add-on names it, and the rest is untouched", async () => {
    const { client } = makeCapabilityClient({
      role: "admin",
      overrides: { data: [{ capability: "channels.manage", granted: false }], error: null },
      addons: addonRows(["tags.manage"]),
    });
    createClient.mockReturnValue(client);
    await expect(requireCapability("channels.manage")).rejects.toThrow("channels.manage");
    createClient.mockReturnValue(client);
    await expect(requireCapability("tags.manage")).resolves.toBeDefined();
  });

  it("cannot lift a person above their base tier: a viewer is not given a write capability, but is given one a viewer may hold", async () => {
    // a capability a viewer may hold but does not by default, when the catalogue has one
    const viewerMay = CAPABILITIES.find((c) => c.minGrantRole === "viewer" && !DEFAULT_CAPABILITIES.viewer.has(c.key) && !FLAGGED_GROUPS.has(c.group));
    const { client } = makeCapabilityClient({ role: "viewer", addons: addonRows(["tags.manage", ...(viewerMay ? [viewerMay.key] : [])]) });
    createClient.mockReturnValue(client);
    await expect(requireCapability("tags.manage")).rejects.toBeInstanceOf(ForbiddenError);
    if (viewerMay) {
      createClient.mockReturnValue(client);
      const ctx = await requireCapability(viewerMay.key);
      expect(ctx.capabilities.has("tags.manage")).toBe(false);
    }
  });

  it("ignore a capability that does not exist", async () => {
    const { client } = makeCapabilityClient({ role: "agent", addons: addonRows(["not.a.capability"]) });
    createClient.mockReturnValue(client);
    const ctx = await requireCapability("messages.send");
    expect(ctx.capabilities.has("not.a.capability")).toBe(false);
  });

  it("are read for this person in this workspace, once per context, and not at all for the owner", async () => {
    const { client, addonQueries } = makeCapabilityClient({ role: "agent" });
    createClient.mockReturnValue(client);
    const ctx = await requireCapability("messages.send");
    await loadCapabilities(ctx);
    await loadCapabilities(ctx);
    expect(addonQueries).toHaveLength(1);
    expect(addonQueries[0]).toEqual([
      ["user_id", "user-1"],
      ["account_id", "acct-1"],
    ]);
    const owner = makeCapabilityClient({ role: "owner" });
    createClient.mockReturnValue(owner.client);
    await requireCapability("roles.manage");
    expect(owner.addonQueries).toHaveLength(0);
  });

  it("fail closed when they cannot be read, but a missing table (191 not applied yet) means there are none", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = makeCapabilityClient({ role: "agent", addons: { data: null, error: { code: "XX000", message: "boom" } } });
    createClient.mockReturnValue(broken.client);
    const err = await requireCapability("messages.send").catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.message).toBe("Could not load permissions");
    for (const code of ["42P01", "PGRST205"]) {
      const { client } = makeCapabilityClient({ role: "agent", addons: { data: null, error: { code, message: "no table" } } });
      createClient.mockReturnValue(client);
      await expect(requireCapability("messages.send")).resolves.toBeDefined();
      createClient.mockReturnValue(client);
      await expect(requireCapability("tags.manage")).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("are read in whichever shape PostgREST embeds them (one object, or a list)", async () => {
    const one = { data: [{ account_addon_roles: { account_addon_role_capabilities: [{ capability: "tags.manage" }] } }], error: null };
    const many = { data: [{ account_addon_roles: [{ account_addon_role_capabilities: [{ capability: "tags.manage" }] }] }], error: null };
    for (const addons of [one, many]) {
      const { client } = makeCapabilityClient({ role: "agent", addons });
      createClient.mockReturnValue(client);
      await expect(requireCapability("tags.manage")).resolves.toBeDefined();
    }
  });
});

describe("requireCapability with more than one key", () => {
  it("needs all of them", async () => {
    const { client } = makeCapabilityClient({
      role: "admin",
      overrides: { data: [{ capability: "channels.view-all", granted: false }], error: null },
    });
    createClient.mockReturnValue(client);
    await expect(requireCapability("channels.manage")).resolves.toBeTruthy();
    await expect(requireCapability("channels.manage", "channels.view-all")).rejects.toThrow("channels.view-all");
  });
});

describe("requireAnyCapability", () => {
  it("passes when any one capability is held", async () => {
    const { client } = makeCapabilityClient({ role: "agent" });
    createClient.mockReturnValue(client);
    const ctx = await requireAnyCapability(["knowledge.publish", "knowledge.draft"]);
    expect(ctx.capabilities.has("knowledge.draft")).toBe(true);
    expect(ctx.capabilities.has("knowledge.publish")).toBe(false);
  });

  it("denies when none is held and names them all", async () => {
    const { client } = makeCapabilityClient({ role: "viewer" });
    createClient.mockReturnValue(client);
    const err = await requireAnyCapability([
      "knowledge.publish",
      "knowledge.draft",
    ]).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.message).toContain("knowledge.publish");
    expect(err.message).toContain("knowledge.draft");
  });

  it("ignores unknown keys", async () => {
    const { client } = makeCapabilityClient({ role: "admin" });
    createClient.mockReturnValue(client);
    await expect(requireAnyCapability(["nope"])).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe("assertCapability", () => {
  it("throws for a capability the context lacks and passes for one it holds", async () => {
    const { client } = makeCapabilityClient({ role: "agent" });
    createClient.mockReturnValue(client);
    const ctx = await requireCapability("comments.moderate");
    expect(() => assertCapability(ctx, "comments.moderate")).not.toThrow();
    expect(() => assertCapability(ctx, "comments.delete")).toThrow(
      "comments.delete",
    );
    expect(() => assertCapability(ctx, "unknown.key")).toThrow(ForbiddenError);
  });
});
