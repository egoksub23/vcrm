import { NextResponse } from 'next/server';
import { requireCapability, toErrorResponse } from '@/lib/auth/account';
import { createAdminPgDb } from '@/lib/postgres/db';
import { addConversationLabelAndDispatch } from '@/lib/conversations/label-events';
import { postInternalComment } from '@/lib/conversations/comment-write';
import type { MacroStep } from '@/types';

type Params = { params: Promise<{ id: string }> };

interface RunBody {
  conversation_id?: string;
}

export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await requireCapability('conversations.manage');
    const { id: macroId } = await params;
    const body = (await request.json().catch(() => null)) as RunBody | null;
    const conversationId = body?.conversation_id;
    if (!conversationId) {
      return NextResponse.json({ error: 'conversation_id required' }, { status: 400 });
    }

    const db = createAdminPgDb();

    // Load the macro and verify ownership
    const { data: macro, error: mErr } = await db
      .from('macros')
      .select('*')
      .eq('id', macroId)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (mErr) return NextResponse.json({ error: mErr.message }, { status: 500 });
    if (!macro) return NextResponse.json({ error: 'not_found' }, { status: 404 });

    // Verify the conversation belongs to this account
    const { data: conv } = await ctx.supabase
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!conv) {
      return NextResponse.json({ error: 'conversation_not_found' }, { status: 404 });
    }

    const steps: MacroStep[] = Array.isArray(macro.steps) ? macro.steps : [];
    const results: { action: string; ok: boolean; error?: string }[] = [];

    for (const step of steps) {
      try {
        if (step.action === 'assign_agent') {
          const { error } = await ctx.supabase
            .from('conversations')
            .update({ assigned_agent_id: step.value || null })
            .eq('id', conversationId)
            .eq('account_id', ctx.accountId);
          results.push({ action: step.action, ok: !error, error: error?.message });
        } else if (step.action === 'set_status') {
          const { error } = await ctx.supabase
            .from('conversations')
            .update({ status: step.value })
            .eq('id', conversationId)
            .eq('account_id', ctx.accountId);
          results.push({ action: step.action, ok: !error, error: error?.message });
        } else if (step.action === 'add_label') {
          if (step.value) {
            await addConversationLabelAndDispatch({
              db: ctx.supabase,
              accountId: ctx.accountId,
              conversationId,
              tagId: step.value,
              appliedByUserId: ctx.userId,
            });
          }
          results.push({ action: step.action, ok: true });
        } else if (step.action === 'send_message') {
          if (step.value?.trim()) {
            await postInternalComment(ctx.supabase, {
              accountId: ctx.accountId,
              conversationId,
              userId: ctx.userId,
              text: step.value.trim(),
              mentions: [],
            });
            results.push({ action: step.action, ok: true });
          } else {
            results.push({ action: step.action, ok: false, error: 'empty message' });
          }
        } else {
          results.push({ action: step.action, ok: false, error: 'unknown_action' });
        }
      } catch (stepErr) {
        results.push({ action: step.action, ok: false, error: String(stepErr) });
      }
    }

    return NextResponse.json({ ok: true, results });
  } catch (err) {
    return toErrorResponse(err);
  }
}
