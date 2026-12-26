import { z } from 'zod';

export const DEFAULT_MODERATION_TIMEOUT_MS = 1500;

export const moderationVerdictSchema = z.object({
  allowed: z.boolean(),
  reason: z.string().trim().min(1).default('ok'),
});
export type ModerationVerdict = z.infer<typeof moderationVerdictSchema>;

export type LlmProvider = 'groq' | 'gemini' | 'openai';

export interface LlmModerationConfig {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

export type LlmModeratorFn = (text: string) => Promise<ModerationVerdict>;

export interface ModerationService {
  moderate(text: string): Promise<ModerationVerdict>;
}

const LEETSPEAK_MAP: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
  '!': 'i',
};

const BLOCKED_WORD_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(fuck|fucker|fucking|motherfucker|shit|bullshit|bitch|asshole|bastard|cunt|dickhead|slut|whore|retard|retarded|nigger|faggot|kike|chink)\b/i,
  /\b(kill\s+yourself|kys|go\s+die|i\s+will\s+kill\s+you|murder\s+you|rape\s+you|shoot\s+you)\b/i,
];

function normalizeForFilter(input: string): string {
  const lower = input.toLowerCase();
  const deLeeted = lower.replace(/[013457@$!]/g, (ch) => LEETSPEAK_MAP[ch] ?? ch);
  // Collapse punctuated single-letter obfuscations like "f.u.c.k" or "s_h_i_t"
  const dePunctuated = deLeeted.replace(/\b([a-z])(?:[.\-_*]+([a-z])){2,}\b/g, (match) =>
    match.replace(/[.\-_*]+/g, ''),
  );
  // Collapse runs of 3+ repeated letters like "fuuuuck" -> "fuck" (keeping max 1 for exact match)
  const collapsed = dePunctuated.replace(/([a-z])\1{2,}/g, '$1');
  return collapsed.replace(/\s+/g, ' ').trim();
}

export function runLocalModerationFilter(text: string): ModerationVerdict {
  const normalized = normalizeForFilter(text);

  for (const pattern of BLOCKED_WORD_PATTERNS) {
    if (pattern.test(normalized) || pattern.test(text)) {
      return {
        allowed: false,
        reason: 'Message contains abusive, hateful, or threatening language.',
      };
    }
  }

  return { allowed: true, reason: 'ok' };
}

function getChatCompletionsUrl(provider: LlmProvider): string {
  switch (provider) {
    case 'groq':
      return 'https://api.groq.com/openai/v1/chat/completions';
    case 'openai':
      return 'https://api.openai.com/v1/chat/completions';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
  }
}

export function createLlmModerator(config: LlmModerationConfig): LlmModeratorFn {
  const timeoutMs = config.timeoutMs ?? DEFAULT_MODERATION_TIMEOUT_MS;
  const endpoint = getChatCompletionsUrl(config.provider);

  return async (text: string): Promise<ModerationVerdict> => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        ...(config.provider === 'groq' && config.model.startsWith('openai/gpt-oss-')
          ? { reasoning_effort: 'low' }
          : {}),
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are a strict live-sports chat moderator. Allow normal cricket banter, cheering, and friendly criticism of play. Block abuse, slurs, harassment, threats, sexual content, and hate speech. Respond ONLY with JSON: {"allowed": boolean, "reason": string}.',
          },
          {
            role: 'user',
            content: JSON.stringify({ message: text }),
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`LLM moderation HTTP ${response.status}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = payload.choices?.[0]?.message?.content;
    if (!rawContent) {
      throw new Error('LLM moderation returned empty content');
    }

    const parsedJson: unknown = JSON.parse(rawContent);
    return moderationVerdictSchema.parse(parsedJson);
  };
}

export interface CreateModerationServiceOptions {
  llmModerator?: LlmModeratorFn;
  timeoutMs?: number;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
}

export function createModerationService(
  options: CreateModerationServiceOptions = {},
): ModerationService {
  const { llmModerator, logger } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_MODERATION_TIMEOUT_MS;

  return {
    async moderate(text: string): Promise<ModerationVerdict> {
      // Stage 1: fast (<1ms) deterministic profanity/slur/threat filter
      const stage1 = runLocalModerationFilter(text);
      if (!stage1.allowed) {
        return stage1;
      }

      // Stage 2: optional low-latency LLM classifier with safe fallback to Stage 1
      if (!llmModerator) {
        return stage1;
      }

      let timer: NodeJS.Timeout | undefined;
      try {
        const verdict = await Promise.race<ModerationVerdict>([
          llmModerator(text),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              reject(new Error('LLM moderation timeout'));
            }, timeoutMs);
            timer.unref();
          }),
        ]);
        return moderationVerdictSchema.parse(verdict);
      } catch (err) {
        logger?.warn({ err }, 'Stage 2 LLM moderation failed; falling back to Stage 1');
        return stage1;
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    },
  };
}
