import type { LlmProvider } from './moderationService.js';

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
}

function getChatCompletionsUrl(provider: LlmProvider): string {
  switch (provider) {
    case 'groq':
      return 'https://api.groq.com/openai/v1/chat/completions';
    case 'openai':
      return 'https://api.openai.com/openai/v1/chat/completions';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
  }
}

export async function completeChat(request: LlmCompletionRequest): Promise<string> {
  const endpoint = getChatCompletionsUrl(request.provider);
  const timeoutMs = request.timeoutMs ?? 2500;

  const body: Record<string, unknown> = {
    model: request.model,
    temperature: request.temperature ?? 0,
    messages: [
      { role: 'system', content: request.systemPrompt },
      { role: 'user', content: request.userContent },
    ],
  };

  if (request.maxTokens !== undefined) {
    body['max_tokens'] = request.maxTokens;
  }
  if (request.provider === 'groq' && request.model.startsWith('openai/gpt-oss-')) {
    body['reasoning_effort'] = 'low';
  }
  if (request.jsonMode) {
    body['response_format'] = { type: 'json_object' };
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${request.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`LLM request failed with HTTP ${response.status}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error('LLM returned empty content');
  }

  return content;
}
