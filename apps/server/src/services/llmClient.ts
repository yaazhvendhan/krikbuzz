import type { LlmProvider } from './moderationService.js';

export type LlmPriority = 'high' | 'low';

export const DEFAULT_LOW_PRIORITY_COOLDOWN_MS = 30_000;
export const MAX_LOW_PRIORITY_COOLDOWN_MS = 120_000;
export const MAX_ERROR_SNIPPET_LENGTH = 240;

export interface LlmFallbackProviderConfig {
  provider: LlmProvider;
  apiKey: string;
  model: string;
}

export interface LlmCompletionRequest {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userContent: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  jsonMode?: boolean;
  priority?: LlmPriority;
  fallbackModels?: ReadonlyArray<string>;
  fallbackProvider?: LlmFallbackProviderConfig;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
}

export interface LlmTarget {
  provider: LlmProvider;
  apiKey: string;
  model: string;
}

export class RateLimitCooldownError extends Error {
  public readonly cooldownUntil: number;
  public readonly retryAfterMs: number;

  constructor(cooldownUntil: number, nowMs: number = Date.now()) {
    const retryAfterMs = Math.max(0, cooldownUntil - nowMs);
    super(`Low-priority LLM calls in rate-limit cooldown for ${Math.ceil(retryAfterMs / 1000)}s`);
    this.name = 'RateLimitCooldownError';
    this.cooldownUntil = cooldownUntil;
    this.retryAfterMs = retryAfterMs;
  }
}

export class LlmHttpError extends Error {
  public readonly status: number;
  public readonly retryAfterMs: number | null;
  public readonly bodySnippet: string;
  public readonly provider: LlmProvider;
  public readonly model: string;

  constructor(params: {
    status: number;
    retryAfterMs: number | null;
    bodySnippet: string;
    provider: LlmProvider;
    model: string;
  }) {
    const retryPart =
      params.retryAfterMs !== null ? ` retry-after=${Math.ceil(params.retryAfterMs / 1000)}s` : '';
    const snippetPart = params.bodySnippet ? ` body="${params.bodySnippet}"` : '';
    super(
      `LLM request failed (${params.provider}/${params.model}) with HTTP ${params.status}${retryPart}${snippetPart}`,
    );
    this.name = 'LlmHttpError';
    this.status = params.status;
    this.retryAfterMs = params.retryAfterMs;
    this.bodySnippet = params.bodySnippet;
    this.provider = params.provider;
    this.model = params.model;
  }
}

let lowPriorityCooldownUntil = 0;

export function getLowPriorityCooldownUntil(): number {
  return lowPriorityCooldownUntil;
}

export function resetLlmCircuitBreaker(): void {
  lowPriorityCooldownUntil = 0;
}

export function parseRetryAfterMs(
  headerValue: string | null,
  nowMs: number = Date.now(),
): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return null;
  }

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }

  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }

  return null;
}

export function sanitizeErrorSnippet(rawBody: string, apiKey?: string): string {
  let sanitized = rawBody.replace(/\s+/g, ' ').trim();
  if (!sanitized) {
    return '';
  }

  if (apiKey && apiKey.length >= 6) {
    sanitized = sanitized.split(apiKey).join('[REDACTED]');
  }

  sanitized = sanitized
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(gsk_|sk-|AIza)[A-Za-z0-9._-]{8,}\b/g, '$1[REDACTED]');

  if (sanitized.length > MAX_ERROR_SNIPPET_LENGTH) {
    return `${sanitized.slice(0, MAX_ERROR_SNIPPET_LENGTH)}...`;
  }
  return sanitized;
}

export function clampCooldownMs(retryAfterMs: number | null): number {
  const base =
    retryAfterMs !== null && retryAfterMs > 0 ? retryAfterMs : DEFAULT_LOW_PRIORITY_COOLDOWN_MS;
  return Math.min(Math.max(base, 1_000), MAX_LOW_PRIORITY_COOLDOWN_MS);
}

export function getChatCompletionsUrl(provider: LlmProvider): string {
  switch (provider) {
    case 'groq':
      return 'https://api.groq.com/openai/v1/chat/completions';
    case 'openai':
      return 'https://api.openai.com/openai/v1/chat/completions';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
    case 'openrouter':
      return 'https://openrouter.ai/api/v1/chat/completions';
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function buildTargetList(request: LlmCompletionRequest): LlmTarget[] {
  const targets: LlmTarget[] = [
    {
      provider: request.provider,
      apiKey: request.apiKey,
      model: request.model,
    },
  ];

  const seen = new Set<string>([`${request.provider}:${request.model}`]);

  for (const fallbackModel of request.fallbackModels ?? []) {
    const trimmed = fallbackModel.trim();
    if (!trimmed) {
      continue;
    }
    const key = `${request.provider}:${trimmed}`;
    if (!seen.has(key)) {
      seen.add(key);
      targets.push({
        provider: request.provider,
        apiKey: request.apiKey,
        model: trimmed,
      });
    }
  }

  if (
    request.fallbackProvider &&
    request.fallbackProvider.apiKey.trim() &&
    request.fallbackProvider.model.trim()
  ) {
    const trimmedModel = request.fallbackProvider.model.trim();
    const key = `${request.fallbackProvider.provider}:${trimmedModel}`;
    if (!seen.has(key)) {
      targets.push({
        provider: request.fallbackProvider.provider,
        apiKey: request.fallbackProvider.apiKey.trim(),
        model: trimmedModel,
      });
    }
  }

  return targets;
}

async function callSingleTarget(target: LlmTarget, request: LlmCompletionRequest): Promise<string> {
  const endpoint = getChatCompletionsUrl(target.provider);
  const timeoutMs = request.timeoutMs ?? 2500;

  const body: Record<string, unknown> = {
    model: target.model,
    temperature: request.temperature ?? 0,
    messages: [
      { role: 'system', content: request.systemPrompt },
      { role: 'user', content: request.userContent },
    ],
  };

  if (request.maxTokens !== undefined) {
    body['max_tokens'] = request.maxTokens;
  }
  if (target.provider === 'groq' && target.model.startsWith('openai/gpt-oss-')) {
    body['reasoning_effort'] = 'low';
  }
  if (request.jsonMode) {
    body['response_format'] = { type: 'json_object' };
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${target.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    let rawBody = '';
    try {
      rawBody = await response.text();
    } catch {
      rawBody = '';
    }
    const bodySnippet = sanitizeErrorSnippet(rawBody, target.apiKey);
    throw new LlmHttpError({
      status: response.status,
      retryAfterMs,
      bodySnippet,
      provider: target.provider,
      model: target.model,
    });
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error(`LLM (${target.provider}/${target.model}) returned empty content`);
  }

  return content;
}

export async function completeChat(request: LlmCompletionRequest): Promise<string> {
  const priority: LlmPriority = request.priority ?? 'high';
  const nowMs = Date.now();

  if (priority === 'low' && nowMs < lowPriorityCooldownUntil) {
    throw new RateLimitCooldownError(lowPriorityCooldownUntil, nowMs);
  }

  const targets = buildTargetList(request);
  let lastError: unknown;
  let sawRateLimit = false;
  let maxRetryAfterMs: number | null = null;

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    if (!target) {
      continue;
    }

    try {
      return await callSingleTarget(target, request);
    } catch (err) {
      lastError = err;

      if (err instanceof LlmHttpError) {
        if (err.status === 429) {
          sawRateLimit = true;
          if (err.retryAfterMs !== null) {
            maxRetryAfterMs =
              maxRetryAfterMs === null
                ? err.retryAfterMs
                : Math.max(maxRetryAfterMs, err.retryAfterMs);
          }
        }

        const hasNextTarget = i < targets.length - 1;
        if (hasNextTarget && isRetryableStatus(err.status)) {
          request.logger?.warn(
            {
              priority,
              provider: err.provider,
              model: err.model,
              status: err.status,
              retryAfterMs: err.retryAfterMs,
              bodySnippet: err.bodySnippet,
            },
            'Primary LLM failed with retryable status; attempting fallback target',
          );
          continue;
        }
      }

      break;
    }
  }

  if (priority === 'low' && sawRateLimit) {
    const cooldownMs = clampCooldownMs(maxRetryAfterMs);
    lowPriorityCooldownUntil = Date.now() + cooldownMs;
    request.logger?.warn(
      {
        priority,
        cooldownMs,
        retryAfterMs: maxRetryAfterMs,
      },
      'Low-priority LLM hit HTTP 429; entering cooldown circuit breaker',
    );
  }

  throw lastError;
}
