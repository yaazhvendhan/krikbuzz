import type { BallPayload, CommentaryFrame } from '@krikbuzz/shared';
import type { QueryExecutor } from '../db/pool.js';
import { completeChat } from './llmClient.js';
import type { LlmProvider } from './moderationService.js';

export const MAX_COMMENTARY_WORDS = 22;
export const DEFAULT_COMMENTARY_TIMEOUT_MS = 3000;

export interface SingleDeliveryInput {
  batter: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  extraType: BallPayload['extraType'];
  isWicket: boolean;
  wicketType: string | null;
  over: number;
  ballInOver: number;
}

export type CommentaryGeneratorFn = (delivery: SingleDeliveryInput) => Promise<string>;

export function toSingleDeliveryInput(ball: BallPayload): SingleDeliveryInput {
  return {
    batter: ball.batter,
    bowler: ball.bowler,
    runsBatter: ball.runsBatter,
    runsExtras: ball.runsExtras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    over: ball.over,
    ballInOver: ball.ballInOver,
  };
}

export function trimCommentaryWords(text: string, maxWords: number = MAX_COMMENTARY_WORDS): string {
  const cleaned = text
    .replace(/^["']|["']$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return '';
  }
  const words = cleaned.split(' ');
  if (words.length <= maxWords) {
    return cleaned;
  }
  return `${words
    .slice(0, maxWords)
    .join(' ')
    .replace(/[,;:.!?]+$/, '')}.`;
}

export function buildFallbackCommentary(delivery: SingleDeliveryInput): string {
  const { batter, bowler, runsBatter, runsExtras, extraType, isWicket, wicketType } = delivery;

  if (isWicket) {
    const how = wicketType ? wicketType.replace(/_/g, ' ') : 'out';
    return `${bowler} strikes! ${batter} is dismissed (${how}) — huge breakthrough!`;
  }

  if (extraType === 'wide') {
    return `Wide ball from ${bowler}, drifts down the leg side for ${runsExtras} extra.`;
  }

  if (extraType === 'noball') {
    if (runsBatter > 0) {
      return `No-ball from ${bowler} and ${batter} punishes it for ${runsBatter} plus the extra!`;
    }
    return `No-ball from ${bowler}, oversteps the line for ${runsExtras} extra run.`;
  }

  if (extraType === 'bye' || extraType === 'legbye') {
    const label = extraType === 'legbye' ? 'leg bye' : 'bye';
    const unit = runsExtras === 1 ? label : `${label}s`;
    return `${batter} and partner sneak ${runsExtras} ${unit} off ${bowler}.`;
  }

  if (runsBatter === 6) {
    return `Massive SIX! ${batter} launches ${bowler} high over the boundary rope!`;
  }
  if (runsBatter === 4) {
    return `Crisp FOUR! ${batter} threads ${bowler} cleanly to the boundary.`;
  }
  if (runsBatter === 0) {
    return `Dot ball — ${bowler} keeps it tight against ${batter}.`;
  }

  const runWord = runsBatter === 1 ? 'single' : `${runsBatter} runs`;
  return `${batter} rotates strike with a tidy ${runWord} off ${bowler}.`;
}

export function createLlmCommentaryGenerator(config: {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}): CommentaryGeneratorFn {
  return async (delivery: SingleDeliveryInput): Promise<string> => {
    const content = await completeChat({
      provider: config.provider,
      apiKey: config.apiKey,
      model: config.model,
      temperature: 0.4,
      maxTokens: 300,
      timeoutMs: config.timeoutMs ?? DEFAULT_COMMENTARY_TIMEOUT_MS,
      systemPrompt:
        'You are a live cricket commentator. Write exactly ONE punchy commentary sentence (maximum 22 words) describing ONLY the provided delivery JSON. Do not invent match history, scores, or venue details.',
      userContent: JSON.stringify(delivery),
    });
    return content;
  };
}

export interface CommentaryServiceOptions {
  pool: QueryExecutor;
  generator?: CommentaryGeneratorFn;
  publishCommentary?: (frame: CommentaryFrame) => Promise<void>;
  timeoutMs?: number;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
    error: (obj: Record<string, unknown>, msg: string) => void;
  };
}

export class CommentaryService {
  private readonly pool: QueryExecutor;
  private readonly generator?: CommentaryGeneratorFn;
  private readonly publishCommentary?: (frame: CommentaryFrame) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly logger?: CommentaryServiceOptions['logger'];

  constructor(options: CommentaryServiceOptions) {
    this.pool = options.pool;
    this.generator = options.generator;
    this.publishCommentary = options.publishCommentary;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_COMMENTARY_TIMEOUT_MS;
    this.logger = options.logger;
  }

  // Fire-and-forget entry point so commentary NEVER blocks ball persistence or WS broadcast.
  trigger(ball: BallPayload): void {
    void this.generatePersistAndPublish(ball).catch((err: unknown) => {
      this.logger?.error(
        { err, matchId: ball.matchId, seq: ball.seq },
        'Async commentary pipeline failed',
      );
    });
  }

  async generatePersistAndPublish(ball: BallPayload): Promise<string> {
    const delivery = toSingleDeliveryInput(ball);
    let commentary = '';

    if (this.generator) {
      let timer: NodeJS.Timeout | undefined;
      try {
        const raw = await Promise.race<string>([
          this.generator(delivery),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              reject(new Error('Commentary LLM timeout'));
            }, this.timeoutMs);
            timer.unref();
          }),
        ]);
        commentary = trimCommentaryWords(raw);
      } catch (err) {
        this.logger?.warn(
          { err, matchId: ball.matchId, seq: ball.seq },
          'Commentary LLM failed; using deterministic template fallback',
        );
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    }

    if (!commentary) {
      commentary = buildFallbackCommentary(delivery);
    }

    await this.pool.query(`UPDATE balls SET commentary = $1 WHERE seq = $2`, [
      commentary,
      ball.seq,
    ]);

    if (this.publishCommentary) {
      const frame: CommentaryFrame = {
        type: 'commentary',
        seq: ball.seq,
        matchId: ball.matchId,
        commentary,
      };
      await this.publishCommentary(frame);
    }

    return commentary;
  }
}
