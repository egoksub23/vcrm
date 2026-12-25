import { NextResponse } from 'next/server';
import { requireCapability, toErrorResponse } from '@/lib/auth/account';
import { createAdminPgDb } from '@/lib/postgres/db';
import type { Macro, MacroStep } from '@/types';

export async function GET(_req: Request) {
  try {
    const { accountId } = await requireCapability('messages.send');
    const db = createAdminPgDb();
    const { data, error } = await db
      .from('macros')
      .select('*')
      .eq('account_id', accountId)
      .order('name');
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json((data ?? []) as Macro[]);
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireCapability('conversations.manage');
    const body = (await request.json().catch(() => null)) as {
      name?: string;
      description?: string;
      steps?: MacroStep[];
    } | null;
    if (!body?.name?.trim()) {
      return NextResponse.json({ error: 'name required' }, { status: 400 });
    }
    const steps = Array.isArray(body.steps) ? body.steps.slice(0, 10) : [];
    const { data, error } = await supabase
      .from('macros')
      .insert({
        account_id: accountId,
        name: body.name.trim(),
        description: body.description?.trim() || null,
        steps,
        created_by: userId,
      })
      .select()
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json(data as Macro, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
