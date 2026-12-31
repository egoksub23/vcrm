import { NextResponse } from 'next/server';
import { requireCapability, toErrorResponse } from '@/lib/auth/account';
import { createAdminPgDb } from '@/lib/postgres/db';

type Params = { params: Promise<{ id: string }> };

// GET — list who is currently viewing this conversation (last_seen_at within 60s)
export async function GET(_req: Request, { params }: Params) {
  try {
    const { accountId, userId, capabilities } = await requireCapability('messages.send');
    const { id: conversationId } = await params;
    const db = createAdminPgDb();
    const since = new Date(Date.now() - 60_000).toISOString();
    const { data, error } = await db
      .from('conversation_viewers')
      .select('user_id, last_seen_at, profiles(full_name, avatar_url)')
      .eq('conversation_id', conversationId)
      .eq('account_id', accountId)
      .gte('last_seen_at', since);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const seesOthers = capabilities.has('members.view');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const viewers = (data ?? []).filter((r: any) => seesOthers || r.user_id === userId).map((r: any) => ({
      user_id: r.user_id,
      full_name: r.profiles?.full_name ?? 'Unknown',
      avatar_url: r.profiles?.avatar_url ?? null,
      last_seen_at: r.last_seen_at,
    }));
    return NextResponse.json(viewers);
  } catch (err) {
    return toErrorResponse(err);
  }
}

// POST — upsert the current user's viewer heartbeat
export async function POST(_req: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireCapability('messages.send');
    const { id: conversationId } = await params;
    const { error } = await supabase
      .from('conversation_viewers')
      .upsert(
        {
          conversation_id: conversationId,
          user_id: userId,
          account_id: accountId,
          last_seen_at: new Date().toISOString(),
        },
        { onConflict: 'conversation_id,user_id' },
      );
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

// DELETE — remove viewer record (called on unmount)
export async function DELETE(_req: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireCapability('messages.send');
    const { id: conversationId } = await params;
    const { error } = await supabase
      .from('conversation_viewers')
      .delete()
      .eq('conversation_id', conversationId)
      .eq('user_id', userId)
      .eq('account_id', accountId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
