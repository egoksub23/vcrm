import { NextResponse } from 'next/server';
import { requireCapability, toErrorResponse } from '@/lib/auth/account';
import { createAdminPgDb } from '@/lib/postgres/db';
import type { Macro, MacroStep } from '@/types';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  try {
    const { accountId } = await requireCapability('messages.send');
    const { id } = await params;
    const db = createAdminPgDb();
    const { data, error } = await db
      .from('macros')
      .select('*')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    return NextResponse.json(data as Macro);
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireCapability('conversations.manage');
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as {
      name?: string;
      description?: string;
      steps?: MacroStep[];
    } | null;
    if (!body?.name?.trim()) {
      return NextResponse.json({ error: 'name required' }, { status: 400 });
    }
    const steps = Array.isArray(body.steps) ? body.steps.slice(0, 10) : [];
    const { error } = await supabase
      .from('macros')
      .update({
        name: body.name.trim(),
        description: body.description?.trim() || null,
        steps,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('account_id', accountId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireCapability('conversations.manage');
    const { id } = await params;
    const { error } = await supabase
      .from('macros')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
