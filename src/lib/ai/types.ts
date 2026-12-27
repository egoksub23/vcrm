// ============================================================
// Shared types for the AI reply assistant (bring-your-own-key).
//
// One small provider-agnostic surface so the inbox draft route and the
// inbound auto-reply bot both talk to `generateReply` without caring
// whether the account is on OpenAI or Anthropic.
// ============================================================

/**
 * `openai_compatible` is any service that speaks the OpenAI chat-completions
 * dialect at a custom `baseUrl` — Kimi (Moonshot), DeepSeek, a gateway.
 */
export type AiProvider = 'openai' | 'anthropic' | 'openai_compatible'

/**
 * Account AI setup, decrypted and ready to use. Produced by
 * `loadAiConfig` — `apiKey` is the plaintext BYO provider key
 * (stored AES-256-GCM-encrypted at rest).
 */
export interface AiConfig {
  provider: AiProvider
  model: string
  apiKey: string
  /** API root for `openai_compatible`; null for the built-in providers. */
  baseUrl: string | null
  systemPrompt: string | null
  isActive: boolean
  autoReplyEnabled: boolean
  autoReplyChat: boolean
  autoReplyEmail: boolean
  autoReplySocial: boolean
  autoReplyMaxPerConversation: number
  /** Where auto-reply hands a conversation off when the model bails: an
   *  agent's `auth.users.id`, or null to leave it unassigned (drop into
   *  the shared queue). */
  handoffAgentId: string | null
  /** Optional OpenAI-compatible key for embeddings. When set, the
   *  knowledge base is embedded and semantic retrieval turns on; when
   *  null, retrieval falls back to lexical full-text search. */
  embeddingsApiKey: string | null
  /** Optional OpenAI-compatible embeddings endpoint (API root) and model.
   *  Null = OpenAI's own endpoint and text-embedding-3-small. */
  embeddingsBaseUrl?: string | null
  embeddingsModel?: string | null
  /** Which additional connection served this config (null = the account's
   *  default connection). Set by `loadAiConfig` for a routed task. */
  connectionId?: string | null
  /** Monthly token budget for the account; null/undefined = no limit. */
  monthlyTokenBudget?: number | null
  /** When true, AI replies follow the customer's detected language rather
   *  than defaulting to the workspace language. Default: true. */
  replyInCustomerLanguage?: boolean
}

/** A single conversation turn in the shape both providers accept. */
export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

/**
 * Token counts for one provider call, normalized across OpenAI
 * (`prompt`/`completion`) and Anthropic (`input`/`output`). Null when
 * the provider didn't return usage. Logged to `ai_usage_log`.
 */
export interface AiUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** Anthropic prompt caching: input tokens served from the cache / written to it.
   *  Both are ALREADY inside `promptTokens` (and so in `totalTokens` and the
   *  monthly budget); they are informational, never added on top. Omitted when 0. */
  cacheReadTokens?: number
  cacheWriteTokens?: number
  /** OpenAI reasoning models: hidden reasoning tokens. Already inside
   *  `completionTokens` (billed as output); informational only. Omitted when 0. */
  reasoningTokens?: number
}

/** Raw text + usage a provider adapter returns before handoff parsing. */
export interface ProviderResult {
  text: string
  usage: AiUsage | null
}

/** Outcome of a generation call. */
export interface GenerateResult {
  /** The reply text, with any handoff sentinel stripped. */
  text: string
  /** True when the model asked to hand off to a human (auto-reply mode). */
  handoff: boolean
  /** Provider token usage for this call, or null when unavailable. */
  usage: AiUsage | null
}

/**
 * Typed error for every AI failure mode. `status` maps cleanly to an
 * HTTP response in the draft route; `code` lets the UI/tests branch
 * (invalid_key vs rate_limited vs timeout, etc.).
 */
export class AiError extends Error {
  readonly code: string
  readonly status: number
  constructor(message: string, opts: { code?: string; status?: number } = {}) {
    super(message)
    this.name = 'AiError'
    this.code = opts.code ?? 'ai_error'
    this.status = opts.status ?? 502
  }
}
