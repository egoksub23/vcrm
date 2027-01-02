import { NextResponse } from "next/server";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";

export async function GET() {
  try {
    const ctx = await getCurrentAccount();
    // team_members has no account_id of its own; the team carries it.
    const { data: teams, error: teamsError } = await ctx.supabase
      .from("teams")
      .select("id")
      .eq("account_id", ctx.accountId);
    if (teamsError) {
      console.error("[GET /api/account/team-member-counts] teams fetch error:", teamsError);
      return NextResponse.json({ error: "Failed to load team members" }, { status: 500 });
    }
    const teamIds = ((teams ?? []) as { id: string }[]).map((team) => team.id);
    if (teamIds.length === 0) return NextResponse.json({ counts: {} });

    const { data, error } = await ctx.supabase
      .from("team_members")
      .select("team_id")
      .in("team_id", teamIds)
      .limit(5000);
    if (error) {
      console.error("[GET /api/account/team-member-counts] fetch error:", error);
      return NextResponse.json({ error: "Failed to load team members" }, { status: 500 });
    }
    const counts: Record<string, number> = {};
    for (const row of (data ?? []) as { team_id: string }[]) {
      counts[row.team_id] = (counts[row.team_id] ?? 0) + 1;
    }
    return NextResponse.json({ counts });
  } catch (err) {
    return toErrorResponse(err);
  }
}
