import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireCapability,
  toErrorResponse,
} from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import { validateAiCredentials } from '@/lib/ai/validate'
import { embedTexts } from '@/lib/ai/embeddings'
import { validateBaseUrl } from '@/lib/ai/base-url'
import { hostOf, normalizeBaseUrl } from '@/lib/ai/presets'
import { AiError, type AiProvider } from '@/lib/ai/types'

const PROVIDERS: AiProvider[] = ['openai', 'anthropic', 'openai_compatible']

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

/**
 * GET /api/ai/config
 *
 * Any member may read the config so the inbox/settings can reflect
 * whether AI is set up. The encrypted key is NEVER returned — only a
 * `has_key` flag; the settings form shows a masked placeholder.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()

    const { data, error } = await supabase
      .from('ai_configs')
      // `api_key` is selected only to derive `has_key` — it is stripped
      // out below and never returned to the client.
      .select(
        'provider, base_url, model, system_prompt, is_active, auto_reply_enabled, auto_reply_chat, auto_reply_email, auto_reply_social, auto_reply_max_per_conversation, handoff_agent_id, data_notice_ack_at, api_key, embeddings_api_key, embeddings_base_url, embeddings_model',
      )
      .eq('account_id', accountId)
      .maybeSingle()

    if (error) {
      console.error('[ai/config GET] fetch error:', error)
      return NextResponse.json(
        { error: 'Failed to load AI configuration' },
        { status: 500 },
      )
    }

    if (!data) return NextResponse.json({ configured: false })
    // The keys are selected only to derive the has_* flags; neither is
    // returned to the client.
    const { api_key, embeddings_api_key, ...safe } = data
    return NextResponse.json({
      configured: true,
      has_key: !!api_key,
      has_embeddings_key: !!embeddings_api_key,
      ...safe,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/config  (admin+)
 *
 * Upsert the account's AI config. Validates the key with the provider
 * before persisting (mirrors the WhatsApp config verifying with Meta
 * first), then stores the key AES-256-GCM-encrypted. When `api_key` is
 * omitted the existing stored key is reused (the form sends it only
 * when the user re-enters it).
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireCapability('ai.configure')

    const limit = checkRateLimit(`ai-config:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return bad('Invalid request body')

    const provider = body.provider as AiProvider
    if (!PROVIDERS.includes(provider)) {
      return bad('provider must be "openai", "anthropic" or "openai_compatible"')
    }

    // An OpenAI-compatible provider needs a public https base URL (the
    // server will call it with the stored key), and nothing else may carry one.
    let baseUrl: string | null = null
    if (provider === 'openai_compatible') {
      const checked = await validateBaseUrl(body.base_url)
      if (!checked.ok) {
        return NextResponse.json(
          { error: 'That base URL can’t be used.', code: checked.code },
          { status: 400 },
        )
      }
      baseUrl = checked.url
    }
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    if (!model) return bad('model is required')

    const systemPrompt =
      typeof body.system_prompt === 'string' && body.system_prompt.trim()
        ? body.system_prompt.trim()
        : null
    const isActive = body.is_active === true
    const autoReplyChat = body.auto_reply_chat === true
    const autoReplyEmail = body.auto_reply_email === true
    const autoReplySocial = body.auto_reply_social === true
    const autoReplyEnabled = autoReplyChat || autoReplyEmail || autoReplySocial

    let maxPer = Number(body.auto_reply_max_per_conversation)
    if (!Number.isFinite(maxPer)) maxPer = 3
    maxPer = Math.min(20, Math.max(1, Math.floor(maxPer)))

    // Handoff routing target for auto-reply. A non-empty string must be a
    // member of this account (else the conversation would be assigned to a
    // stranger); an empty string / null means "leave unassigned" (the
    // shared queue). Absent → left unchanged on update below.
    const rawHandoff =
      typeof body.handoff_agent_id === 'string' ? body.handoff_agent_id.trim() : ''
    const handoffProvided = 'handoff_agent_id' in body
    let handoffAgentId: string | null = null
    if (rawHandoff) {
      const { data: member } = await supabase
        .from('profiles')
        .select('user_id')
        .eq('account_id', accountId)
        .eq('user_id', rawHandoff)
        .maybeSingle()
      if (!member) return bad('handoff_agent_id must be a member of this account')
      handoffAgentId = rawHandoff
    }

    const rawKey = typeof body.api_key === 'string' ? body.api_key.trim() : ''

    // Embeddings key (optional, for semantic KB search): a non-empty
    // string sets/replaces it; an explicit null clears it; absent leaves
    // it unchanged. The form only sends it when the admin edits it.
    const rawEmbeddingsKey =
      typeof body.embeddings_api_key === 'string'
        ? body.embeddings_api_key.trim()
        : ''
    const clearEmbeddingsKey = body.embeddings_api_key === null

    // Optional embeddings service (any OpenAI-compatible host) and model.
    // Absent leaves them unchanged; '' or null clears (back to OpenAI).
    let embeddingsBaseUrl: string | null | undefined
    if (body.embeddings_base_url !== undefined) {
      if (body.embeddings_base_url === null || body.embeddings_base_url === '') {
        embeddingsBaseUrl = null
      } else {
        const checked = await validateBaseUrl(body.embeddings_base_url)
        if (!checked.ok) return bad('The embeddings URL is not usable (it must be a public https address).')
        embeddingsBaseUrl = checked.url
      }
    }
    let embeddingsModel: string | null | undefined
    if (body.embeddings_model !== undefined) {
      embeddingsModel =
        typeof body.embeddings_model === 'string' && body.embeddings_model.trim()
          ? body.embeddings_model.trim().slice(0, 100)
          : null
    }

    // Reuse the stored key when the form didn't send a fresh one.
    const { data: existing } = await supabase
      .from('ai_configs')
      .select('id, provider, base_url, model, api_key, data_notice_ack_at')
      .eq('account_id', accountId)
      .maybeSingle()

    // The stored key may only be reused for the provider and URL it was
    // saved for — otherwise an admin (who can't read it) could aim it at a
    // host they control.
    const sameTarget =
      !!existing &&
      existing.provider === provider &&
      normalizeBaseUrl(existing.base_url ?? '') === normalizeBaseUrl(baseUrl ?? '')

    let apiKeyPlain: string
    if (rawKey) {
      apiKeyPlain = rawKey
    } else if (existing?.api_key && !sameTarget) {
      return NextResponse.json(
        { error: 'Enter the API key again when changing the provider or URL.', code: 'key_required' },
        { status: 400 },
      )
    } else if (existing?.api_key) {
      try {
        apiKeyPlain = decrypt(existing.api_key)
      } catch {
        return bad('Stored API key could not be decrypted — re-enter your key.')
      }
    } else {
      return bad('api_key is required')
    }

    // Only spend a provider round-trip when the credentials that affect
    // reachability actually changed. A save that just flips a toggle or
    // edits the system prompt on an existing, already-validated config
    // skips the call — no wasted token/latency on the account's key.
    const credentialsChanged =
      !existing ||
      rawKey !== '' ||
      !sameTarget ||
      model !== existing.model

    // Customer messages will be sent to a third party: an admin has to say
    // they understand that, once per host (and again if the host changes).
    let noticeAckAt: string | null = null
    if (provider === 'openai_compatible') {
      const sameHost = sameTarget && !!existing?.data_notice_ack_at
      if (!sameHost) {
        if (body.data_notice_ack !== true) {
          return NextResponse.json(
            {
              error: `Confirm that customer messages will be sent to ${hostOf(baseUrl)}.`,
              code: 'data_notice_required',
            },
            { status: 400 },
          )
        }
        noticeAckAt = new Date().toISOString()
      }
    }

    if (credentialsChanged) {
      try {
        await validateAiCredentials({
          provider,
          model,
          apiKey: apiKeyPlain,
          baseUrl,
          systemPrompt,
          isActive,
          autoReplyEnabled,
          autoReplyChat,
          autoReplyEmail,
          autoReplySocial,
          autoReplyMaxPerConversation: maxPer,
          handoffAgentId: null,
          embeddingsApiKey: null,
        })
      } catch (err) {
        if (err instanceof AiError) {
          return NextResponse.json(
            { error: err.message, code: err.code },
            { status: 400 },
          )
        }
        console.error('[ai/config POST] validation error:', err)
        return bad('Could not validate the API key with the provider.')
      }
    }

    // Validate a new embeddings key before storing (a cheap 1-input
    // embed), same "verify before save" discipline as the chat key.
    if (rawEmbeddingsKey) {
      try {
        await embedTexts(rawEmbeddingsKey, ['ping'], {
          baseUrl: embeddingsBaseUrl,
          model: embeddingsModel,
        })
      } catch (err) {
        if (err instanceof AiError) {
          return NextResponse.json(
            { error: `Embeddings key: ${err.message}`, code: err.code },
            { status: 400 },
          )
        }
        console.error('[ai/config POST] embeddings validation error:', err)
        return bad('Could not validate the embeddings key.')
      }
    }

    const encryptedKey = rawKey ? encrypt(rawKey) : null
    const shared: Record<string, unknown> = {
      provider,
      base_url: baseUrl,
      model,
      system_prompt: systemPrompt,
      is_active: isActive,
      auto_reply_enabled: autoReplyEnabled,
      auto_reply_chat: autoReplyChat,
      auto_reply_email: autoReplyEmail,
      auto_reply_social: autoReplySocial,
      auto_reply_max_per_conversation: maxPer,
    }
    if (noticeAckAt) {
      shared.data_notice_ack_at = noticeAckAt
      shared.data_notice_ack_by = userId
    } else if (provider !== 'openai_compatible') {
      shared.data_notice_ack_at = null
      shared.data_notice_ack_by = null
    }
    // Only touch the handoff target when the form actually sent the field,
    // so a partial save (e.g. flipping a toggle) doesn't wipe it.
    if (handoffProvided) shared.handoff_agent_id = handoffAgentId
    if (embeddingsBaseUrl !== undefined) shared.embeddings_base_url = embeddingsBaseUrl
    if (embeddingsModel !== undefined) shared.embeddings_model = embeddingsModel
    if (rawEmbeddingsKey) {
      shared.embeddings_api_key = encrypt(rawEmbeddingsKey)
    } else if (clearEmbeddingsKey) {
      shared.embeddings_api_key = null
    }

    if (existing) {
      const { error: upErr } = await supabase
        .from('ai_configs')
        .update(encryptedKey ? { ...shared, api_key: encryptedKey } : shared)
        .eq('account_id', accountId)
      if (upErr) {
        console.error('[ai/config POST] update error:', upErr)
        return NextResponse.json(
          { error: 'Failed to save AI configuration' },
          { status: 500 },
        )
      }
    } else {
      const { error: insErr } = await supabase.from('ai_configs').insert({
        account_id: accountId,
        created_by: userId,
        api_key: encryptedKey, // guaranteed non-null: rawKey required when no existing row
        ...shared,
      })
      if (insErr) {
        console.error('[ai/config POST] insert error:', insErr)
        return NextResponse.json(
          { error: 'Failed to save AI configuration' },
          { status: 500 },
        )
      }
    }

    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/ai/config  (admin+)
 *
 * Removes the account's AI config (turns everything off and forgets the
 * key). Also used to recover from a corrupted encrypted key.
 */
export async function DELETE() {
  try {
    const { supabase, accountId } = await requireCapability('ai.configure')
    const { error } = await supabase
      .from('ai_configs')
      .delete()
      .eq('account_id', accountId)
    if (error) {
      console.error('[ai/config DELETE] error:', error)
      return NextResponse.json(
        { error: 'Failed to delete AI configuration' },
        { status: 500 },
      )
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
