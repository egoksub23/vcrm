import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { createAdminPgDb } from '@/lib/postgres/db'
import { AiError } from '@/lib/ai/types'

type RephraseInstruction = 'formal' | 'shorter' | 'friendly' | 'grammar'

const VALID_INSTRUCTIONS = new Set<RephraseInstruction>(['formal', 'shorter', 'friendly', 'grammar'])

const INSTRUCTION_PROMPTS: Record<RephraseInstruction, string> = {
  formal:
    'Rewrite the following message to be more formal and professional. Keep the same meaning. Return ONLY the rewritten text, no explanation.',
  shorter:
    'Rewrite the following message to be shorter and more concise. Keep all key information. Return ONLY the rewritten text, no explanation.',
  friendly:
    'Rewrite the following message to be warmer and more friendly. Keep the same meaning. Return ONLY the rewritten text, no explanation.',
  grammar:
    'Fix grammar, spelling, and punctuation errors in the following message. Return ONLY the corrected text, no explanation.',
}

/**
 * POST /api/ai/rephrase  (agent+)
 *
 * Body: { text: string, instruction: 'formal' | 'shorter' | 'friendly' | 'grammar' }
 * Returns: { text: string }
 *
 * Rewrites the given text according to the requested instruction using the
 * account's configured AI provider. Read-only: nothing is stored.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireCapability('ai.use')

    const limit = checkRateLimit(`ai-rephrase:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const text = body && typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) {
      return NextResponse.json({ error: 'text is required' }, { status: 400 })
    }
    if (text.length > 4000) {
      return NextResponse.json({ error: 'text is too long (max 4000 characters)' }, { status: 400 })
    }
    const instruction: RephraseInstruction = body?.instruction
    if (!VALID_INSTRUCTIONS.has(instruction)) {
      return NextResponse.json(
        { error: 'instruction must be one of: formal, shorter, friendly, grammar' },
        { status: 400 },
      )
    }

    const config = await loadAiConfig(supabase, accountId, { task: 'draft' }).catch((err) => {
      console.error('[ai/rephrase] loadAiConfig error:', err)
      throw new AiError('Stored API key could not be decrypted.', {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        {
          error: 'AI assistant is not set up. Enable it in Settings → AI Assistant.',
          code: 'ai_not_configured',
        },
        { status: 400 },
      )
    }

    const { text: rephrased } = await generateReply({
      config,
      systemPrompt: INSTRUCTION_PROMPTS[instruction],
      messages: [{ role: 'user', content: text }],
      guard: { db: createAdminPgDb(), accountId },
      maxOutputTokens: 1000,
    })

    return NextResponse.json({ text: rephrased.trim() })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return toErrorResponse(err)
  }
}
