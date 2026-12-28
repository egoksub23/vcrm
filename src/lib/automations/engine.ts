import type {
  Automation,
  AutomationLogStepResult,
  AutomationStep,
  AutomationTriggerType,
  ConditionStepConfig,
  KeywordMatchTriggerConfig,
  InteractiveReplyTriggerConfig,
  TagTriggerConfig,
  ConversationLabelTriggerConfig,
  SendMessageStepConfig,
  SendButtonsStepConfig,
  SendListStepConfig,
  SendTemplateStepConfig,
  SendWebhookStepConfig,
  TagStepConfig,
  UpdateContactFieldStepConfig,
  WaitStepConfig,
  CreateDealStepConfig,
  AssignConversationStepConfig,
  AssignToTeamStepConfig,
  SetPriorityStepConfig,
  SetLifecycleStageStepConfig,
  CreateTicketStepConfig,
  SendSignDocumentStepConfig,
  SignDocumentEventTriggerConfig,
} from '@/types'
import { createAdminPgDb } from '@/lib/postgres/db'
import { isAccountActive } from '@/lib/platform/active'
import { closeConversation, chainOf } from '@/lib/conversations/close'
import { isAiStepType } from './step-kinds'
import { createAiCaller } from './ai/caller'
import { executeAiStep, describeResult, type PlannedStepType } from './ai/run'
import { applyEffects } from './ai/apply'
import { planCreateTicket, applyCreateTicket } from './ai/create-ticket'
import { AI_LOG_OUTPUT_CHARS, type AiStepResult, type AiStepRuntime } from './ai/types'
import { clip, interpolatePlain, needsContactScope } from './ai/parsers'
import { signEventMatches, type SignEventContext } from './sign-event'
import { runSendSignDocument } from './send-sign-document'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import {
  addConversationLabelIfAbsent,
  removeConversationLabel as removeConversationLabelRow,
} from '@/lib/conversations/label-write'
import { MAX_TAG_CHAIN_DEPTH, getTagChainDepth } from '@/lib/contacts/tag-chain'
import { engineSendText, engineSendTemplate, engineSendInteractive } from './meta-send'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { pinnedFetch } from '@/lib/net/safe-fetch'
import { matchesWholeWord } from './keyword-match'

// Re-exported: the matcher moved to ./keyword-match so client code (the
// auto-label settings test box) can use it without pulling in this
// server-only module.
export { matchesWholeWord }

// ------------------------------------------------------------
// Public API
// ------------------------------------------------------------

export interface AutomationContext {
  /** Raw message text, for keyword_match + message_content conditions. */
  message_text?: string
  /** Conversation the event belongs to, if any. */
  conversation_id?: string
  /** Arbitrary variables accumulated during execution. */
  vars?: Record<string, unknown>
  /** The tag id that was added, for tag_added trigger. */
  tag_id?: string
  /** Agent the conversation was assigned to, for conversation_assigned. */
  agent_id?: string
  /** Button / list-row id the customer tapped, for interactive_reply. */
  interactive_reply_id?: string
  /** The closing note, for conversation_closed. */
  closure_note?: string
  /** The document and the event, for sign_document_event. Read by {{ sign.* }}; never holds an email, a phone number or a token. */
  sign?: SignEventContext
}

export interface DispatchInput {
  /** Account-level tenancy key. Drives the lookup of which active
   *  automations to fire — `automations.account_id` is the tenant
   *  isolation after migration 017. Replaces the previous `userId`
   *  field; the per-automation user_id is read off each row when
   *  needed (sender identity for outbound messages, log audit). */
  accountId: string
  triggerType: AutomationTriggerType
  contactId?: string | null
  context?: AutomationContext
}

/**
 * Fire all active automations matching the given trigger for an
 * account.
 *
 * Must never throw — callers use fire-and-forget from the webhook.
 * All errors are caught and logged; per-automation failures are
 * recorded into automation_logs with status='failed'.
 */
export async function runAutomationsForTrigger(input: DispatchInput): Promise<void> {
  try {
    const db = createAdminPgDb()

    // A suspended workspace (migration 132) does nothing in the
    // background: no automation fires, whatever event reached us.
    if (!(await isAccountActive(db, input.accountId))) return

    // Tenant isolation. `contactId` can be caller-supplied (the manual
    // POST /api/automations/engine entrypoint reads it straight from the
    // request body), and every step below runs through the service-role
    // client, which bypasses RLS. So before any step can touch the
    // contact, verify it actually belongs to this account. A foreign or
    // forged id is refused silently — callers are fire-and-forget, and a
    // distinct error would leak whether a given contact UUID exists.
    if (input.contactId) {
      const { data: owned, error: ownErr } = await db
        .from('contacts')
        .select('id')
        .eq('id', input.contactId)
        .eq('account_id', input.accountId)
        .maybeSingle()
      if (ownErr) {
        console.error('[automations] contact ownership check failed:', ownErr)
        return
      }
      if (!owned) {
        console.warn('[automations] contact not in account, refusing dispatch', input.contactId)
        return
      }
    }

    // Auto-label by category (migration 067). Every channel's inbound path
    // already dispatches new_message_received exactly once per customer
    // message, so hooking here covers WhatsApp, Web Widget, Messenger,
    // Instagram, and both email channels without touching six webhooks.
    // Runs BEFORE automations so a rule that labels the conversation is
    // visible to (and can trigger) the automations below. Dynamic import:
    // auto-label reuses this module's keyword matcher, and label-events
    // already imports this module — a static import would be a cycle.
    if (
      input.triggerType === 'new_message_received' &&
      input.context?.conversation_id &&
      input.context.message_text
    ) {
      const { applyAutoLabels } = await import('@/lib/conversations/auto-label')
      await applyAutoLabels({
        db,
        accountId: input.accountId,
        conversationId: input.context.conversation_id,
        text: input.context.message_text,
        context: input.context,
      })
    }

    const { data: automations, error } = await db
      .from('automations')
      .select('*')
      .eq('account_id', input.accountId)
      .eq('trigger_type', input.triggerType)
      .eq('is_active', true)

    if (error) {
      console.error('[automations] fetch failed:', error)
      return
    }
    if (!automations || automations.length === 0) return

    // Loop guard: an automation that led to this dispatch (it closed the
    // conversation that fired conversation_closed, say) never runs again for it.
    const chain = chainOf(input.context?.vars)

    for (const automation of automations as Automation[]) {
      if (!triggerMatches(automation, input.context)) continue
      if (chain.includes(automation.id)) {
        console.warn('[automations] skipping an automation already in this run chain', automation.id)
        continue
      }
      try {
        await executeAutomation(automation, input)
      } catch (err) {
        console.error('[automations] execute failed:', automation.id, err)
      }
    }
  } catch (err) {
    console.error('[automations] dispatch failed:', err)
  }
}

/**
 * Resume a run that was parked at a wait step. Called from the cron
 * endpoint after it grabs a due `automation_pending_executions` row.
 */
export async function resumePendingExecution(pending: {
  id: string
  automation_id: string
  /** Audit-only; the automation row carries account_id for tenancy. */
  user_id: string
  /** Account-scoped lookups read from the automation row, so this
   *  field is just here to mirror the row shape and keep the cron's
   *  pass-through self-documenting. */
  account_id: string
  contact_id: string | null
  log_id: string | null
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  next_step_position: number
  context: AutomationContext
}): Promise<void> {
  const db = createAdminPgDb()
  const { data: automation, error } = await db
    .from('automations')
    .select('*')
    .eq('id', pending.automation_id)
    .single()

  if (error || !automation) {
    console.error('[automations] resume: missing automation', pending.automation_id, error)
    await markPending(pending.id, 'failed')
    return
  }

  try {
    await executeStepsFrom({
      automation: automation as Automation,
      contactId: pending.contact_id,
      context: pending.context ?? {},
      parentStepId: pending.parent_step_id,
      branch: pending.branch,
      startPosition: pending.next_step_position,
      logId: pending.log_id,
      triggerEvent: 'resumed_wait',
    })
    await markPending(pending.id, 'done')
  } catch (err) {
    console.error('[automations] resume failed:', err)
    await markPending(pending.id, 'failed')
  }
}

// ------------------------------------------------------------
// Internal execution
// ------------------------------------------------------------

async function executeAutomation(automation: Automation, input: DispatchInput) {
  const db = createAdminPgDb()

  const { data: log, error: logErr } = await db
    .from('automation_logs')
    .insert({
      automation_id: automation.id,
      // Tenancy: matches automation.account_id (NOT NULL post-017).
      account_id: automation.account_id,
      // Audit: keeps the historical "author of this automation"
      // pointer so logs still attribute to the right user even
      // after teammates join the account.
      user_id: automation.user_id,
      contact_id: input.contactId ?? null,
      trigger_event: input.triggerType,
      steps_executed: [],
      // Seeded pessimistically. The row is written BEFORE any step runs,
      // and every terminal path below overwrites it (`appendResults` at
      // the outermost scope, or `finalizeLog`). Seeding 'success' meant a
      // run that died mid-flight — the process frozen, the pod recycled —
      // left a permanent `status: 'success'` with `steps_executed: []`,
      // indistinguishable from an automation that genuinely had nothing
      // to do. 'failed' inverts that: the status only becomes success if
      // execution actually reached the end. See issue #409.
      status: 'failed',
    })
    .select()
    .single()

  if (logErr || !log) {
    console.error('[automations] cannot create log:', logErr)
    return
  }

  await executeStepsFrom({
    automation,
    contactId: input.contactId ?? null,
    context: input.context ?? {},
    parentStepId: null,
    branch: null,
    startPosition: 0,
    logId: log.id,
    triggerEvent: input.triggerType,
  })

  // Atomic counter update via the SQL function from migration 007.
  // Doing this with a client-side read-modify-write raced when the
  // same automation fired for two contacts simultaneously — both
  // would read N and both write N+1, losing one count permanently.
  const { error: rpcErr } = await db.rpc('increment_automation_execution_count', {
    p_automation_id: automation.id,
  })
  if (rpcErr) {
    console.error('[automations] increment counter failed:', rpcErr)
  }
}

interface ExecuteArgs {
  automation: Automation
  contactId: string | null
  context: AutomationContext
  parentStepId: string | null
  branch: 'yes' | 'no' | null
  startPosition: number
  logId: string | null
  triggerEvent: string
  /** The contact's name, email, phone and company, loaded the first time a step's text needs {{ contact.* }}. */
  contact?: Record<string, unknown>
}

async function executeStepsFrom(args: ExecuteArgs): Promise<void> {
  const db = createAdminPgDb()

  const baseQuery = db
    .from('automation_steps')
    .select('*')
    .eq('automation_id', args.automation.id)
    .gte('position', args.startPosition)
    .order('position', { ascending: true })

  const scoped =
    args.parentStepId === null
      ? baseQuery.is('parent_step_id', null)
      : baseQuery.eq('parent_step_id', args.parentStepId).eq('branch', args.branch ?? 'yes')

  const { data: steps, error: stepsErr } = await scoped

  if (stepsErr) {
    await finalizeLog(args.logId, 'failed', stepsErr.message)
    return
  }
  if (!steps || steps.length === 0) {
    if (args.parentStepId === null && args.logId) {
      await finalizeLog(args.logId, 'success', null)
    }
    return
  }

  const results: AutomationLogStepResult[] = []
  let status: 'success' | 'partial' | 'failed' = 'success'
  let errorMessage: string | null = null

  for (const step of steps as AutomationStep[]) {
    // `wait` is the suspension point: enqueue and stop processing this
    // scope. The cron endpoint will pick it up later.
    if (step.step_type === 'wait') {
      const cfg = step.step_config as WaitStepConfig
      const ms = waitMs(cfg)
      await db.from('automation_pending_executions').insert({
        automation_id: args.automation.id,
        // Tenancy: account_id required NOT NULL post-017.
        account_id: args.automation.account_id,
        user_id: args.automation.user_id,
        contact_id: args.contactId,
        log_id: args.logId,
        parent_step_id: args.parentStepId,
        branch: args.branch,
        next_step_position: step.position + 1,
        context: args.context,
        run_at: new Date(Date.now() + ms).toISOString(),
        status: 'pending',
      })
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail: `waiting ${cfg.amount} ${cfg.unit}`,
      })
      status = 'partial'
      await appendResults(args.logId, results, status, errorMessage)
      return
    }

    try {
      // AI steps. Ask AI (a Condition whose subject is `ai_question`) and AI
      // reply branch like a condition: yes/no columns, or Answered / Couldn't
      // answer. The other AI steps run straight through.
      const aiKind = aiPlannedType(step)
      if (aiKind) {
        const ai = await runAiForEngine(step, aiKind, args)
        results.push(ai.entry)
        if (ai.stop) {
          status = 'failed'
          errorMessage = ai.entry.detail ?? 'AI step failed'
          break
        }
        if (ai.branch) {
          await executeStepsFrom({
            ...args,
            parentStepId: step.id,
            branch: ai.branch,
            startPosition: 0,
            logId: args.logId,
          })
        }
        continue
      }

      if (step.step_type === 'condition') {
        const cfg = step.step_config as ConditionStepConfig
        const taken = await evaluateCondition(cfg, args)
        results.push({
          step_id: step.id,
          step_type: 'condition',
          status: 'success',
          detail: `branch=${taken ? 'yes' : 'no'}`,
        })
        // Recurse into the chosen branch at position 0 (children use their
        // own ordering within the branch scope).
        await executeStepsFrom({
          ...args,
          parentStepId: step.id,
          branch: taken ? 'yes' : 'no',
          startPosition: 0,
          logId: args.logId,
        })
        continue
      }

      const out = await runStep(step, args)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        ...(typeof out === 'string' ? { detail: out } : out),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'failed',
        detail: msg,
      })
      status = 'failed'
      errorMessage = msg
      break
    }
  }

  if (args.parentStepId === null) {
    await appendResults(args.logId, results, status, errorMessage)
  } else {
    // Nested branch — just append results; parent scope decides final status.
    await appendResults(args.logId, results, null, errorMessage)
  }
}

/** What a step reports: a detail line, or (AI steps, Create ticket) more. */
type StepOutput = string | Pick<AutomationLogStepResult, 'detail' | 'status' | 'outcome' | 'tokens' | 'output'>

async function runStep(step: AutomationStep, args: ExecuteArgs): Promise<StepOutput> {
  const db = createAdminPgDb()

  switch (step.step_type) {
    case 'send_message': {
      const cfg = step.step_config as SendMessageStepConfig
      if (!args.contactId) throw new Error('send_message needs a contact')
      await loadContactScope(args, cfg.text)
      const text = interpolate(cfg.text, args)
      if (!text.trim()) throw new Error('send_message has empty text')
      const conversationId = await resolveConversationId(args)
      const { whatsapp_message_id } = await engineSendText({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        text,
      })
      // A widget send has no Meta wamid — engineSendText is
      // channel-aware (delegates to sendMessageToConversation), so this
      // step also works on web-widget conversations.
      return whatsapp_message_id ? `sent via Meta (${whatsapp_message_id})` : 'sent'
    }

    case 'send_buttons':
    case 'send_list': {
      const payload = step.step_config as SendButtonsStepConfig | SendListStepConfig
      if (!args.contactId) throw new Error(`${step.step_type} needs a contact`)
      // Validate against Meta's limits before the network call so a bad
      // payload surfaces as a clear failed-step detail rather than a raw
      // Meta 400 mid-conversation.
      const check = validateInteractivePayload(payload)
      if (!check.ok) throw new Error(check.error)
      const conversationId = await resolveConversationId(args)
      await assertWhatsappChannel(conversationId, step.step_type)
      const { whatsapp_message_id } = await engineSendInteractive({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        payload,
      })
      return `interactive sent via Meta (${whatsapp_message_id})`
    }

    case 'send_template': {
      const cfg = step.step_config as SendTemplateStepConfig
      if (!args.contactId) throw new Error('send_template needs a contact')
      if (!cfg.template_name) throw new Error('send_template needs template_name')
      const conversationId = await resolveConversationId(args)
      await assertWhatsappChannel(conversationId, step.step_type)
      // Meta templates use positional {{1}}, {{2}}, … placeholders, so
      // we MUST emit params in strict numeric order. Lexicographic sort
      // of "1", "2", …, "10" yields "1", "10", "2", … which silently
      // scrambles every template with ≥10 variables.
      const params = cfg.variables
        ? Object.keys(cfg.variables)
            .sort((a, b) => {
              const na = Number(a)
              const nb = Number(b)
              const aNum = Number.isFinite(na)
              const bNum = Number.isFinite(nb)
              if (aNum && bNum) return na - nb
              if (aNum) return -1
              if (bNum) return 1
              return a.localeCompare(b)
            })
            .map((k) => String(cfg.variables![k]))
        : []
      const { whatsapp_message_id } = await engineSendTemplate({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        templateName: cfg.template_name,
        language: cfg.language,
        params,
      })
      return `template sent via Meta (${whatsapp_message_id})`
    }

    case 'add_tag': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('add_tag needs contact + tag_id')
      const added = await addContactTagIfAbsent(db, {
        accountId: args.automation.account_id,
        contactId: args.contactId,
        tagId: cfg.tag_id,
      })
      if (!added) return `tag ${cfg.tag_id} already present`

      const depth = getTagChainDepth(args.context)
      if (depth >= MAX_TAG_CHAIN_DEPTH) {
        console.warn('[automations] tag_added chain depth limit reached', {
          automationId: args.automation.id,
          contactId: args.contactId,
          tagId: cfg.tag_id,
          depth,
        })
        return `tag ${cfg.tag_id} added; tag_added dispatch skipped at depth ${depth}`
      }

      await runAutomationsForTrigger({
        accountId: args.automation.account_id,
        triggerType: 'tag_added',
        contactId: args.contactId,
        context: {
          ...args.context,
          tag_id: cfg.tag_id,
          vars: {
            ...(args.context.vars ?? {}),
            _tag_chain_depth: depth + 1,
          },
        },
      })
      return `tag ${cfg.tag_id} added and tag_added dispatched`
    }

    case 'remove_tag': {
      // See add_tag: tenant scoping relies on the runAutomationsForTrigger
      // ownership guard, since contact_tags carries no account_id.
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('remove_tag needs contact + tag_id')
      await db
        .from('contact_tags')
        .delete()
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.tag_id)
      return `tag ${cfg.tag_id} removed`
    }

    case 'add_conversation_label': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) {
        throw new Error('add_conversation_label needs a contact + tag_id')
      }
      const conversationId = await resolveConversationId(args)
      const added = await addConversationLabelIfAbsent(db, {
        accountId: args.automation.account_id,
        conversationId,
        tagId: cfg.tag_id,
      })
      if (!added) return `label ${cfg.tag_id} already present`

      const depth = getTagChainDepth(args.context)
      if (depth >= MAX_TAG_CHAIN_DEPTH) {
        console.warn('[automations] conversation_label_added chain depth limit reached', {
          automationId: args.automation.id,
          conversationId,
          tagId: cfg.tag_id,
          depth,
        })
        return `label ${cfg.tag_id} added; conversation_label_added dispatch skipped at depth ${depth}`
      }

      await runAutomationsForTrigger({
        accountId: args.automation.account_id,
        triggerType: 'conversation_label_added',
        contactId: args.contactId,
        context: {
          ...args.context,
          conversation_id: conversationId,
          tag_id: cfg.tag_id,
          vars: {
            ...(args.context.vars ?? {}),
            _tag_chain_depth: depth + 1,
          },
        },
      })
      return `label ${cfg.tag_id} added and conversation_label_added dispatched`
    }

    case 'remove_conversation_label': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) {
        throw new Error('remove_conversation_label needs a contact + tag_id')
      }
      const conversationId = await resolveConversationId(args)
      await removeConversationLabelRow(db, {
        accountId: args.automation.account_id,
        conversationId,
        tagId: cfg.tag_id,
      })
      return `label ${cfg.tag_id} removed`
    }

    case 'assign_conversation': {
      const cfg = step.step_config as AssignConversationStepConfig
      if (!args.contactId) throw new Error('assign_conversation needs a contact')
      let agentId = cfg.agent_id
      if (cfg.mode === 'round_robin') {
        // Atomically claims the account's agent+ profile with the
        // oldest `last_assigned_at` and stamps it to NOW() — see
        // `pick_round_robin_agent` in migration 043. `FOR UPDATE SKIP
        // LOCKED` inside the RPC means two conversations landing at
        // once fan out to different agents instead of racing to read
        // the same "oldest" row.
        const { data, error } = await db.rpc('pick_round_robin_agent', {
          p_account_id: args.automation.account_id,
          p_online_only: cfg.online_only ?? false,
        })
        if (error) throw new Error(`round-robin pick failed: ${error.message}`)
        agentId = (data as string | null) ?? undefined
      } else if (cfg.mode === 'least_loaded') {
        // Picks the agent+ profile with the fewest open conversations
        // right now — see `pick_least_loaded_agent` in migration 053.
        // Read-only (doesn't touch last_assigned_at), so it stays fully
        // independent of the round-robin rotation cursor above.
        const { data, error } = await db.rpc('pick_least_loaded_agent', {
          p_account_id: args.automation.account_id,
          p_online_only: cfg.online_only ?? false,
        })
        if (error) throw new Error(`least-loaded pick failed: ${error.message}`)
        agentId = (data as string | null) ?? undefined
      }
      if (!agentId) return 'no agent resolved'
      await db
        .from('conversations')
        .update({ assigned_agent_id: agentId })
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
      return `assigned to ${agentId}`
    }

    case 'assign_to_team': {
      const cfg = step.step_config as AssignToTeamStepConfig
      if (!args.contactId) throw new Error('assign_to_team needs a contact')
      if (!cfg.team_id) throw new Error('assign_to_team needs a team_id')

      // Defense in depth: the service-role client bypasses RLS, so
      // confirm the team belongs to this account before routing to it.
      const { data: team } = await db
        .from('teams')
        .select('id')
        .eq('id', cfg.team_id)
        .eq('account_id', args.automation.account_id)
        .maybeSingle()
      if (!team) return `team ${cfg.team_id} not found`

      let agentId: string | undefined
      if (cfg.mode === 'round_robin') {
        // Rotates within this team only — see `pick_team_round_robin_member`
        // in migration 043. A member's cursor is independent of the
        // account-wide round-robin used by plain `assign_conversation`.
        const { data, error } = await db.rpc('pick_team_round_robin_member', {
          p_team_id: cfg.team_id,
          p_online_only: cfg.online_only ?? false,
        })
        if (error) throw new Error(`team round-robin pick failed: ${error.message}`)
        agentId = (data as string | null) ?? undefined
        if (!agentId) return `team ${cfg.team_id} has no members`
      } else if (cfg.mode === 'least_loaded') {
        // Picks the team member with the fewest open conversations right
        // now — see `pick_least_loaded_team_member` in migration 053.
        const { data, error } = await db.rpc('pick_least_loaded_team_member', {
          p_team_id: cfg.team_id,
          p_online_only: cfg.online_only ?? false,
        })
        if (error) throw new Error(`team least-loaded pick failed: ${error.message}`)
        agentId = (data as string | null) ?? undefined
        if (!agentId) return `team ${cfg.team_id} has no members`
      } else {
        // 'specific' — the chosen agent must actually be on the team,
        // otherwise a stale config (member removed since the step was
        // built) would silently assign outside the team.
        if (!cfg.agent_id) return 'no agent specified'
        const { data: membership } = await db
          .from('team_members')
          .select('user_id')
          .eq('team_id', cfg.team_id)
          .eq('user_id', cfg.agent_id)
          .maybeSingle()
        if (!membership) return `agent ${cfg.agent_id} is not on team ${cfg.team_id}`
        agentId = cfg.agent_id
      }

      await db
        .from('conversations')
        .update({ assigned_team_id: cfg.team_id, assigned_agent_id: agentId })
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
      return `assigned to team ${cfg.team_id} (agent ${agentId})`
    }

    case 'update_contact_field': {
      const cfg = step.step_config as UpdateContactFieldStepConfig
      if (!args.contactId) throw new Error('update_contact_field needs a contact')
      // Resolve workflow variables ({{ vars.* }}, {{ message.text }}) so custom
      // values can be populated dynamically from the triggering context.
      await loadContactScope(args, cfg.value)
      const value = interpolate(cfg.value, args)

      // Custom fields are encoded as `custom:<custom_field_id>`; anything else
      // is a built-in contact column.
      if (cfg.field.startsWith('custom:')) {
        const customFieldId = cfg.field.slice('custom:'.length)
        if (!customFieldId) {
          return `field ${cfg.field} not writable from automations`
        }
        // Defense in depth: the service-role client bypasses RLS, so confirm
        // the field definition belongs to this account before writing.
        const { data: field } = await db
          .from('custom_fields')
          .select('id')
          .eq('id', customFieldId)
          .eq('account_id', args.automation.account_id)
          .maybeSingle()
        if (!field) {
          return `field ${cfg.field} not writable from automations`
        }
        // Upsert on the table's UNIQUE(contact_id, custom_field_id) so repeated
        // runs overwrite rather than duplicate. Tenancy is enforced above and,
        // for the contact side, by the entry-point ownership guard.
        await db
          .from('contact_custom_values')
          .upsert(
            { contact_id: args.contactId, custom_field_id: customFieldId, value },
            { onConflict: 'contact_id,custom_field_id' },
          )
        return `custom field updated`
      }

      const allowed = new Set(['name', 'email', 'company'])
      if (!allowed.has(cfg.field)) {
        return `field ${cfg.field} not writable from automations`
      }
      // Defense in depth: scope the service-role write to the account so
      // a future caller that skips the entry-point ownership guard still
      // cannot write across tenants.
      await db
        .from('contacts')
        .update({ [cfg.field]: value, updated_at: new Date().toISOString() })
        .eq('id', args.contactId)
        .eq('account_id', args.automation.account_id)
      args.contact = undefined // changed: read it again if a later step needs it
      return `${cfg.field} updated`
    }

    case 'create_deal': {
      const cfg = step.step_config as CreateDealStepConfig
      if (!cfg.pipeline_id || !cfg.stage_id) throw new Error('create_deal needs pipeline + stage')
      await loadContactScope(args, cfg.title)
      // Match the account's configured default currency rather than
      // the static `deals.currency` DB default — keeps automation-
      // created deals consistent with the one-currency-per-account
      // rule (issue #218). Fall back to USD if the row is somehow
      // missing the value (pre-021 forks).
      const { data: acct } = await db
        .from('accounts')
        .select('default_currency')
        .eq('id', args.automation.account_id)
        .maybeSingle()
      await db.from('deals').insert({
        // Tenancy + audit, same split as automation_logs above.
        account_id: args.automation.account_id,
        user_id: args.automation.user_id,
        pipeline_id: cfg.pipeline_id,
        stage_id: cfg.stage_id,
        contact_id: args.contactId,
        title: interpolate(cfg.title, args),
        value: cfg.value ?? 0,
        currency: acct?.default_currency ?? 'USD',
        status: 'open',
      })
      return 'deal created'
    }

    case 'send_webhook': {
      const cfg = step.step_config as SendWebhookStepConfig
      if (!cfg.url) throw new Error('send_webhook needs url')
      // SSRF guard: the URL and headers are account-controlled and the
      // server makes the request, so refuse any destination that resolves
      // to a private / loopback / link-local / reserved address. Mirrors
      // the webhook_endpoints delivery path (see lib/webhooks/deliver.ts).
      if (!(await isDeliverableUrl(cfg.url))) {
        throw new Error('send_webhook: destination not allowed')
      }
      await loadContactScope(args, cfg.body_template)
      const body = cfg.body_template ? interpolate(cfg.body_template, args) : JSON.stringify(args.context)
      const res = await pinnedFetch(cfg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.headers ?? {}) },
        body,
        // Do NOT follow redirects — a public URL could 3xx-bounce to an
        // internal address, defeating the guard above. Bound the request
        // so a hung/slow internal host can't tie up the runner.
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`webhook returned ${res.status}`)
      return `webhook ${res.status}`
    }

    case 'close_conversation': {
      if (!args.contactId) throw new Error('close_conversation needs a contact')
      // Scoped to the ONE triggering conversation via resolveConversationId
      // rather than every conversation for this contact — since migration
      // 046 a contact can have both a WhatsApp and a web-widget
      // conversation, and closing by contact_id alone would close both
      // just because one of them fired the automation.
      const conversationId = await resolveConversationId(args)
      // Goes through the same RPC the UI's Close action uses (migration
      // 065) rather than a raw UPDATE, so automation-driven closes get a
      // conversation_events row too — a close with no session-log entry
      // would be a silent gap in the timeline. `closeConversation` wraps that
      // RPC and is also the one place `conversation_closed` is dispatched;
      // this automation is put in the run chain so it cannot re-trigger itself.
      await closeConversation({
        rpcClient: db,
        admin: db,
        accountId: args.automation.account_id,
        conversationId,
        note: `Closed automatically by automation "${args.automation.name}"`,
        closedBy: { type: 'automation', automationId: args.automation.id, automationName: args.automation.name },
        contactId: args.contactId,
        chain: chainOf(args.context.vars),
      })
      return 'conversation closed'
    }

    case 'move_email_to_folder': {
      const folderName = String((step.step_config as Record<string, unknown>).folder_name ?? '').trim()
      if (!folderName) return { status: 'skipped', outcome: 'skipped', detail: 'no folder name configured' }
      const conversationId = args.context.conversation_id
      if (!conversationId) return { status: 'skipped', outcome: 'skipped', detail: 'no conversation' }

      // Load the account's MS365 email config to get an access token.
      const { data: emailCfg } = await db
        .from('email_config')
        .select('*')
        .eq('account_id', args.automation.account_id)
        .maybeSingle()
      if (!emailCfg) return { status: 'skipped', outcome: 'skipped', detail: 'no MS365 email channel connected' }

      const { getValidAccessToken } = await import('@/lib/ms365/token')
      const { listMailFolders, moveMessage } = await import('@/lib/ms365/mail-api')

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const accessToken = await getValidAccessToken(emailCfg as any)

      // Resolve the folder by display name (case-insensitive).
      const folders = await listMailFolders({ accessToken })
      const folder = folders.find(
        (f) => f.displayName.toLowerCase() === folderName.toLowerCase(),
      )
      if (!folder) {
        console.warn(`[automation] move_email_to_folder: folder "${folderName}" not found in mailbox`)
        return { status: 'skipped', outcome: 'skipped', detail: `folder "${folderName}" not found` }
      }

      // Move every inbound email message in this conversation.
      const { data: msgs } = await db
        .from('messages')
        .select('message_id')
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'customer')
        .eq('channel_type', 'email')
        .not('message_id', 'is', null)

      const ids = (msgs ?? []).map((m: { message_id: string | null }) => m.message_id as string).filter(Boolean)
      if (ids.length === 0) return { status: 'skipped', outcome: 'skipped', detail: 'no email messages to move' }

      let moved = 0
      for (const messageId of ids) {
        await moveMessage({ accessToken, messageId, destinationId: folder.id }).catch((err) => {
          console.warn('[automation] move_email_to_folder: failed to move', messageId, err)
        })
        moved++
      }
      return `moved ${moved} message(s) to "${folderName}"`
    }

    case 'create_ticket': {
      const cfg = step.step_config as unknown as CreateTicketStepConfig
      if (!cfg.subject?.trim() && !cfg.ai_write) throw new Error('create_ticket needs a subject')
      const rt = await buildAiRuntime(args, false)
      const plan = await planCreateTicket(cfg, rt)
      if (plan.varsPatch && Object.keys(plan.varsPatch).length > 0) {
        args.context.vars = { ...(args.context.vars ?? {}), ...plan.varsPatch }
      }
      const extra = plan.notes.length > 0 ? `; ${plan.notes.join('; ')}` : ''
      if (plan.skip === 'open_ticket_exists') {
        return {
          status: 'skipped',
          outcome: 'skipped',
          tokens: plan.tokens,
          detail: `skipped: an open ticket already exists for this conversation (#${plan.existing?.number})${extra}`,
        }
      }
      const ticket = await applyCreateTicket(plan, rt, args.automation.name)
      args.context.vars = { ...(args.context.vars ?? {}), ticket_key: ticket.key, ticket_id: ticket.id }
      return {
        status: 'success',
        outcome: plan.usedAi ? 'created_with_ai' : 'created',
        tokens: plan.tokens,
        output: clip(plan.subject, AI_LOG_OUTPUT_CHARS),
        detail: `ticket ${ticket.key} created${plan.usedAi ? ' (text written by AI)' : ''}${extra}`,
      }
    }

    case 'send_sign_document': {
      const cfg = step.step_config as unknown as SendSignDocumentStepConfig
      // Everything the step can template: the contact's details are read once for all of it.
      await loadContactScope(
        args,
        cfg.title,
        cfg.message,
        ...Object.values(cfg.merge_values ?? {}),
        ...(cfg.recipients ?? []).flatMap((r) => [r.full_name, r.email, r.phone]),
        '{{ contact.name }}',
      )
      const out = await runSendSignDocument({
        cfg,
        accountId: args.automation.account_id,
        ownerUserId: args.automation.user_id,
        automation: { id: args.automation.id, name: args.automation.name },
        contactId: args.contactId,
        contact: args.contact ?? null,
        vars: args.context.vars ?? {},
        text: (t) => interpolate(t, args),
      })
      if (Object.keys(out.varsPatch).length > 0) args.context.vars = { ...(args.context.vars ?? {}), ...out.varsPatch }
      return out.step
    }

    case 'set_priority': {
      const cfg = step.step_config as SetPriorityStepConfig
      if (!cfg.priority) throw new Error('set_priority needs a priority')
      const conversationId = await resolveConversationId(args)
      await db
        .from('conversations')
        .update({ priority: cfg.priority, updated_at: new Date().toISOString() })
        .eq('id', conversationId)
      return `priority set to ${cfg.priority}`
    }

    case 'set_lifecycle_stage': {
      const cfg = step.step_config as SetLifecycleStageStepConfig
      if (!cfg.stage) throw new Error('set_lifecycle_stage needs a stage')
      if (!args.contactId) throw new Error('set_lifecycle_stage needs a contact')
      await db
        .from('contacts')
        .update({
          lifecycle_stage: cfg.stage,
          lifecycle_stage_changed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', args.contactId)
      return `lifecycle stage set to ${cfg.stage}`
    }

    default:
      return `unknown step: ${step.step_type}`
  }
}

// ------------------------------------------------------------
// AI steps
//
// The model work (and the decision what to write) lives in ./ai/run, shared
// with the builder's Test panel; this side owns the writes. `executeAiStep`
// returns a plan; here it is applied (send the reply, save contact fields,
// apply labels ...) and its variables are merged into the run.
// ------------------------------------------------------------

/** The AI planner type for a step, or null when it is not an AI step. */
function aiPlannedType(step: AutomationStep): PlannedStepType | null {
  if (isAiStepType(step.step_type)) return step.step_type
  if (step.step_type === 'condition' && (step.step_config as ConditionStepConfig).subject === 'ai_question') {
    return 'ai_question'
  }
  return null
}

/** The conversation for a step that can live without one (AI steps report their own error). */
async function resolveConversationIdOrNull(args: ExecuteArgs): Promise<string | null> {
  try {
    return await resolveConversationId(args)
  } catch {
    return null
  }
}

async function buildAiRuntime(args: ExecuteArgs, dryRun: boolean): Promise<AiStepRuntime> {
  const db = createAdminPgDb()
  const conversationId = await resolveConversationIdOrNull(args)
  const vars = { ...(args.context.vars ?? {}) }
  return {
    db,
    ai: createAiCaller({ db, accountId: args.automation.account_id, conversationId, logUsage: true }),
    accountId: args.automation.account_id,
    automation: { id: args.automation.id, name: args.automation.name },
    conversationId,
    contactId: args.contactId,
    messageText: args.context.message_text,
    vars,
    closureNote: args.context.closure_note ?? (typeof vars.closure_note === 'string' ? vars.closure_note : undefined),
    sign: args.context.sign as unknown as Record<string, unknown> | undefined,
    dryRun,
  }
}

interface AiEngineOutcome {
  entry: AutomationLogStepResult
  branch: 'yes' | 'no' | null
  stop: boolean
}

async function runAiForEngine(
  step: AutomationStep,
  kind: PlannedStepType,
  args: ExecuteArgs,
): Promise<AiEngineOutcome> {
  const db = createAdminPgDb()
  const rt = await buildAiRuntime(args, false)
  const res: AiStepResult = await executeAiStep(kind, step.step_config as Record<string, unknown>, rt)

  // Variables first: the step counter and anything the step produced.
  args.context.vars = { ...(args.context.vars ?? {}), ...res.varsPatch }

  let applied: string[] = []
  if (!res.stop && res.effects.length > 0) {
    applied = await applyEffects(res.effects, {
      db,
      accountId: args.automation.account_id,
      conversationId: rt.conversationId,
      contactId: args.contactId,
      // An AI-applied label / tag behaves exactly like the Add label / Add tag
      // steps, chained triggers and their depth cap included.
      applyLabel: async (tagId) =>
        stepText(
          await runStep(
            { ...step, step_type: 'add_conversation_label', step_config: { tag_id: tagId } } as AutomationStep,
            args,
          ),
        ),
      applyTag: async (tagId) =>
        stepText(
          await runStep({ ...step, step_type: 'add_tag', step_config: { tag_id: tagId } } as AutomationStep, args),
        ),
    })
  }

  const parts = [describeResult(res), ...res.notes, ...applied]
  if (res.branch) parts.push(`branch=${res.branch}`)
  const failedButContinued = !!res.failure && !res.stop
  return {
    entry: {
      step_id: step.id,
      step_type: step.step_type,
      status: res.stop ? 'failed' : failedButContinued ? 'skipped' : 'success',
      detail: parts.join('; '),
      outcome: res.failure ? 'failed' : res.outcome,
      tokens: res.tokens,
      // The output only, cut short. The prompt is never logged.
      output: res.text ? clip(res.text, AI_LOG_OUTPUT_CHARS) : undefined,
    },
    branch: res.branch,
    stop: !!res.stop,
  }
}

function stepText(out: StepOutput): string {
  return typeof out === 'string' ? out : (out.detail ?? '')
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

/**
 * Pick the conversation a send-type step should use. Prefer the id the
 * webhook handed us (it's the one that just got the inbound message);
 * fall back to the contact's conversation for resumed/wait paths and
 * manual engine POSTs. Throws if none exists — send steps have
 * no meaningful target without a conversation.
 *
 * The fallback assumes one conversation per contact, which no longer
 * strictly holds since migration 046 (a contact can have both a
 * WhatsApp and a web-widget conversation): `.maybeSingle()` errors out
 * on 2 rows instead of picking one. Every current trigger dispatch site
 * (the WhatsApp webhook, the widget message route) already passes
 * `context.conversation_id`, so this only bites a contact-only trigger
 * (e.g. `tag_added`) for a contact who has messaged on both channels —
 * narrow enough to leave as a known edge case rather than widen this
 * into a full resolver here.
 */
async function resolveConversationId(args: ExecuteArgs): Promise<string> {
  const fromCtx = args.context.conversation_id
  if (fromCtx) return fromCtx
  if (!args.contactId) throw new Error('cannot resolve conversation: no contact')
  const { data, error } = await createAdminPgDb()
    .from('conversations')
    .select('id')
    .eq('account_id', args.automation.account_id)
    .eq('contact_id', args.contactId)
    .maybeSingle()
  if (error) throw new Error(`conversation lookup failed: ${error.message}`)
  if (!data?.id) {
    const prefix = args.triggerEvent === 'tag_added'
      ? 'tag_added automation cannot send'
      : 'cannot send'
    throw new Error(`${prefix}: contact has no existing conversation`)
  }
  return data.id as string
}

/**
 * Templates and interactive buttons/lists are Meta concepts with no
 * equivalent on the web-chat channel — the builder UI doesn't even
 * offer these steps for a widget-triggered automation, but a step can
 * still reach a widget conversation via a shared/renamed automation.
 * Guard server-side: throws (caught by the caller's existing try/catch,
 * recorded as a normal failed step) rather than silently no-op'ing.
 *
 * Messenger, Instagram (migration 055), Email (migration 056) and
 * Gmail (migration 058) are deliberately NOT allow-listed here either,
 * even though `send_message` already works on all four. Messenger's
 * quick-replies are a different payload shape/limit (max 13 vs
 * WhatsApp's 3 buttons), and none of the four have anything resembling
 * WhatsApp's pre-approved HSM template system — mapping these steps
 * onto them is real, separate scope, not a simple allow-list
 * expansion. Deferred to a fast-follow.
 */
async function assertWhatsappChannel(conversationId: string, stepType: string): Promise<void> {
  const { data, error } = await createAdminPgDb()
    .from('conversations')
    .select('last_channel_type')
    .eq('id', conversationId)
    .single()
  if (error) throw new Error(`conversation lookup failed: ${error.message}`)
  if (data.last_channel_type !== 'whatsapp') {
    throw new Error(`${stepType} is only supported for WhatsApp conversations`)
  }
}

export function triggerMatches(automation: Automation, ctx: AutomationContext | undefined): boolean {
  if (automation.trigger_type === 'keyword_match') {
    const cfg = automation.trigger_config as KeywordMatchTriggerConfig
    if (!cfg?.keywords || cfg.keywords.length === 0) return false
    const text = (ctx?.message_text ?? '').toString()
    if (!text) return false
    if (cfg.match_type === 'word') {
      return cfg.keywords.some((raw) =>
        matchesWholeWord(text, raw, cfg.case_sensitive),
      )
    }
    const haystack = cfg.case_sensitive ? text : text.toLowerCase()
    return cfg.keywords.some((raw) => {
      const k = cfg.case_sensitive ? raw : raw.toLowerCase()
      return cfg.match_type === 'exact' ? haystack === k : haystack.includes(k)
    })
  }

  // Match on the tapped button / list-row id (exact). Lets multi-step
  // menus be chained: automation A sends buttons, automation B fires on
  // the reply id and sends the next step.
  if (automation.trigger_type === 'interactive_reply') {
    const cfg = automation.trigger_config as InteractiveReplyTriggerConfig
    const replyId = ctx?.interactive_reply_id
    if (!replyId || !Array.isArray(cfg?.reply_ids) || cfg.reply_ids.length === 0) {
      return false
    }
    return cfg.reply_ids.includes(replyId)
  }

  if (automation.trigger_type === 'tag_added') {
    const cfg = automation.trigger_config as TagTriggerConfig
    const tagId = ctx?.tag_id
    return Boolean(tagId && cfg?.tag_id && cfg.tag_id === tagId)
  }

  if (automation.trigger_type === 'conversation_label_added') {
    const cfg = automation.trigger_config as ConversationLabelTriggerConfig
    const tagId = ctx?.tag_id
    return Boolean(tagId && cfg?.tag_id && cfg.tag_id === tagId)
  }

  if (automation.trigger_type === 'sign_document_event') {
    return signEventMatches(automation.trigger_config as SignDocumentEventTriggerConfig, ctx?.sign)
  }

  return true
}

async function evaluateCondition(cfg: ConditionStepConfig, args: ExecuteArgs): Promise<boolean> {
  const db = createAdminPgDb()
  switch (cfg.subject) {
    case 'tag_presence': {
      if (!args.contactId || !cfg.operand) return false
      // contact_tags has no account_id column (its RLS keys off the parent
      // contact), so tenant scoping here relies on the contact-ownership
      // guard in runAutomationsForTrigger.
      const { count } = await db
        .from('contact_tags')
        .select('id', { count: 'exact', head: true })
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.operand)
      return (count ?? 0) > 0
    }
    case 'contact_field': {
      if (!args.contactId || !cfg.operand) return false
      // Scope to the account so the condition can't be turned into a
      // cross-tenant read oracle via the service-role client.
      const { data } = await db
        .from('contacts')
        .select(cfg.operand)
        .eq('id', args.contactId)
        .eq('account_id', args.automation.account_id)
        .maybeSingle()
      const v = (data as Record<string, unknown> | null)?.[cfg.operand]
      return v != null && String(v) === String(cfg.value ?? '')
    }
    case 'message_content': {
      const text = (args.context.message_text ?? '').toString()
      return text.toLowerCase().includes((cfg.value ?? '').toLowerCase())
    }
    case 'time_of_day': {
      // operand form "HH:mm-HH:mm" — true if now is within that window
      // (supports over-midnight ranges like "18:00-09:00").
      const [from, to] = (cfg.operand ?? '').split('-')
      if (!from || !to) return false
      const now = new Date()
      const mins = now.getHours() * 60 + now.getMinutes()
      const parse = (s: string) => {
        const [h, m] = s.split(':').map(Number)
        return (h || 0) * 60 + (m || 0)
      }
      const f = parse(from)
      const t = parse(to)
      return f <= t ? mins >= f && mins < t : mins >= f || mins < t
    }
    case 'channel_type': {
      if (!cfg.operand) return false
      const allowed = new Set(String(cfg.operand).split(',').map((s) => s.trim()).filter(Boolean))
      if (allowed.size === 0) return false
      const conversationId = args.context.conversation_id
      if (!conversationId) return false
      const { data } = await db
        .from('conversations')
        .select('channel_type')
        .eq('id', conversationId)
        .eq('account_id', args.automation.account_id)
        .maybeSingle()
      return data?.channel_type != null && allowed.has(data.channel_type)
    }
    default:
      return false
  }
}

function waitMs(cfg: WaitStepConfig): number {
  const unitMs = cfg.unit === 'days' ? 86_400_000 : cfg.unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(1_000, cfg.amount * unitMs)
}

/**
 * Fill {{ message.text }}, {{ vars.x }}, {{ closure.note }}, {{ sign.reference }} and
 * {{ contact.name }} (the contact is read by `loadContactScope` before the step runs).
 * One implementation with the AI steps' text (interpolatePlain); unknown names become empty.
 */
function interpolate(s: string, args: ExecuteArgs): string {
  return interpolatePlain(s, {
    message: { text: String(args.context.message_text ?? '') },
    vars: args.context.vars,
    closure: { note: String(args.context.closure_note ?? '') },
    contact: args.contact,
    sign: args.context.sign as unknown as Record<string, unknown> | undefined,
  })
}

/** Read the contact once, only when a text of the step mentions {{ contact.* }}. */
async function loadContactScope(args: ExecuteArgs, ...templates: (string | undefined)[]): Promise<void> {
  if (args.contact || !args.contactId || !needsContactScope(...templates)) return
  const { data } = await createAdminPgDb()
    .from('contacts')
    .select('name, email, company, phone')
    .eq('id', args.contactId)
    .eq('account_id', args.automation.account_id)
    .maybeSingle()
  const c = (data ?? {}) as Record<string, unknown>
  const name = typeof c.name === 'string' ? c.name : ''
  args.contact = { ...c, first_name: name.split(/\s+/)[0] ?? '' }
}

async function appendResults(
  logId: string | null,
  newItems: AutomationLogStepResult[],
  status: 'success' | 'partial' | 'failed' | null,
  errorMessage: string | null,
) {
  if (!logId) return
  const db = createAdminPgDb()
  const { data: existing } = await db
    .from('automation_logs')
    .select('steps_executed, status')
    .eq('id', logId)
    .single()
  const merged = [
    ...((existing?.steps_executed as AutomationLogStepResult[] | undefined) ?? []),
    ...newItems,
  ]
  const update: Record<string, unknown> = { steps_executed: merged }
  // Only overwrite status on the outermost scope — nested branches pass null.
  if (status !== null) {
    update.status = status
  }
  if (errorMessage) update.error_message = errorMessage
  await db.from('automation_logs').update(update).eq('id', logId)
}

async function finalizeLog(
  logId: string | null,
  status: 'success' | 'partial' | 'failed',
  errorMessage: string | null,
) {
  if (!logId) return
  await createAdminPgDb()
    .from('automation_logs')
    .update({ status, error_message: errorMessage })
    .eq('id', logId)
}

async function markPending(id: string, status: 'done' | 'failed') {
  await createAdminPgDb()
    .from('automation_pending_executions')
    .update({ status })
    .eq('id', id)
}
