import type { BallPayload, CommentaryFrame } from '@krikbuzz/shared';
import type { QueryExecutor } from '../db/pool.js';
import {
  completeChat,
  RateLimitCooldownError,
  type LlmFallbackProviderConfig,
} from './llmClient.js';
import type { LlmProvider } from './moderationService.js';

export const MAX_COMMENTARY_WORDS = 22;
export const DEFAULT_COMMENTARY_TIMEOUT_MS = 3000;
export const COMMENTARY_MAX_TOKENS = 60;

export const COMMENTARY_SYSTEM_PROMPT =
  "You are a live Indian TV cricket commentator. Write ONE punchy, complete sentence (10-18 words) using ONLY the provided ball data. Never mention things that did NOT happen (never say 'no extras' or 'no wicket'). Never use the word 'boundary' unless runsBatter is 4 or 6. If wicketType is 'run_out', do not credit the bowler with the wicket.";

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

export interface CompactDeliveryPayload {
  batter: string;
  bowler: string;
  over: number;
  ballInOver: number;
  runsBatter?: number;
  runsExtras?: number;
  extraType?: Exclude<BallPayload['extraType'], 'none'>;
  isWicket?: true;
  wicketType?: string;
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

export function toCompactDeliveryPayload(delivery: SingleDeliveryInput): CompactDeliveryPayload {
  const compact: CompactDeliveryPayload = {
    batter: delivery.batter,
    bowler: delivery.bowler,
    over: delivery.over,
    ballInOver: delivery.ballInOver,
  };

  if (delivery.runsBatter > 0) {
    compact.runsBatter = delivery.runsBatter;
  }
  if (delivery.runsExtras > 0) {
    compact.runsExtras = delivery.runsExtras;
  }
  if (delivery.extraType !== 'none') {
    compact.extraType = delivery.extraType;
  }
  if (delivery.isWicket) {
    compact.isWicket = true;
    if (delivery.wicketType) {
      compact.wicketType = delivery.wicketType;
    }
  }

  return compact;
}

export function formatWicketTypeLabel(wicketType: string | null | undefined): string {
  if (!wicketType) {
    return 'out';
  }
  return wicketType.replace(/_/g, ' ');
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

function pickTemplate(templates: ReadonlyArray<string>, seq: number): string {
  const index = Math.abs(Math.trunc(seq)) % templates.length;
  return templates[index] ?? templates[0] ?? '';
}

export function buildFallbackCommentary(delivery: SingleDeliveryInput, seq = 0): string {
  const { batter, bowler, runsBatter, runsExtras, extraType, isWicket, wicketType } = delivery;

  if (isWicket) {
    const rawType = (wicketType ?? '').toLowerCase();
    const how = formatWicketTypeLabel(wicketType);

    if (rawType === 'run_out') {
      return pickTemplate(
        [
          `Direct chaos in the middle — ${batter} is caught short and given run out!`,
          `Big mix-up between the wickets and ${batter} has to walk back, run out!`,
          `Sharp fielding seals it! ${batter} is stranded well short for a run out.`,
          `That is a crucial run out — ${batter} dives desperately but falls short of the crease.`,
          `Quick work in the field removes ${batter} via a decisive run out!`,
          `Heartbreak for ${batter}, who departs run out after a risky call for a run.`,
        ],
        seq,
      );
    }

    if (rawType === 'bowled') {
      return pickTemplate(
        [
          `Timber! ${bowler} crashes through the gate and castles ${batter} cleanly!`,
          `${bowler} hits the stumps! ${batter} is bowled and the crowd erupts!`,
          `What a delivery from ${bowler}, sneaking past ${batter} to rattle the timber!`,
          `Right through the defences! ${bowler} sends ${batter} packing, bowled!`,
          `Stumps disturbed! ${bowler} strikes a huge blow by bowling ${batter}.`,
          `Pure gold from ${bowler} — beats the bat and bowls ${batter}!`,
        ],
        seq,
      );
    }

    if (rawType === 'caught') {
      return pickTemplate(
        [
          `In the air and taken! ${bowler} gets the breakthrough as ${batter} is caught!`,
          `${batter} mistimes it off ${bowler} and picks out the fielder — caught!`,
          `Huge wicket for ${bowler}! ${batter} holes out safely into waiting hands.`,
          `Edge and gone! ${bowler} draws the mistake and ${batter} departs caught.`,
          `Safe pair of hands closes the deal — ${bowler} removes ${batter}, caught!`,
          `${bowler} celebrates as ${batter} hits it straight to a fielder and walks off.`,
        ],
        seq,
      );
    }

    if (rawType === 'lbw') {
      return pickTemplate(
        [
          `Big shout and the finger goes up! ${bowler} traps ${batter} lbw!`,
          `Plumb in front! ${bowler} beats ${batter} on the pad for an lbw wicket.`,
          `${bowler} attacks the stumps and pins ${batter} dead in front — lbw!`,
          `Pad first and right in line! ${bowler} dismisses ${batter} via lbw.`,
          `Deadly accuracy from ${bowler} traps ${batter} right in front of the sticks!`,
          `Huge appeal confirmed — ${bowler} breaks through with ${batter} out lbw!`,
        ],
        seq,
      );
    }

    if (rawType === 'stumped') {
      return pickTemplate(
        [
          `Lightning work behind the stumps! ${batter} is stumped off ${bowler}!`,
          `${bowler} outfoxes ${batter} in flight and the keeper finishes the stumping!`,
          `Beaten in the air! ${batter} drags the foot out and is stumped off ${bowler}.`,
          `Clever tweak from ${bowler} draws ${batter} forward — cleanly stumped!`,
          `Flash of the gloves! ${batter} is caught out of the crease, stumped off ${bowler}.`,
          `${bowler} claims the wicket as ${batter} misses the charge and is stumped!`,
        ],
        seq,
      );
    }

    return pickTemplate(
      [
        `${bowler} strikes! ${batter} is dismissed (${how}) — huge breakthrough!`,
        `Big moment as ${bowler} removes ${batter}, out ${how}!`,
        `Wicket! ${bowler} gets the reward with ${batter} departing (${how}).`,
        `${batter} has to walk after being dismissed ${how} off ${bowler}.`,
        `Massive scalp for ${bowler} — ${batter} falls (${how})!`,
        `Breakthrough delivered by ${bowler} as ${batter} goes back (${how}).`,
      ],
      seq,
    );
  }

  if (extraType === 'wide') {
    const extraWord = runsExtras === 1 ? 'extra run' : `${runsExtras} extra runs`;
    return pickTemplate(
      [
        `Wide ball from ${bowler}, drifting too far outside the tramline for ${extraWord}.`,
        `${bowler} loses line down leg and concedes a wide worth ${extraWord}.`,
        `Signal goes up — ${bowler} strays wide of ${batter} for ${extraWord}.`,
        `Easy leave for ${batter} as ${bowler} pushes a wide down the channel.`,
        `Wayward line from ${bowler} gifts ${extraWord} on a wide delivery.`,
        `Umpire stretches both arms — wide called against ${bowler} for ${extraWord}.`,
      ],
      seq,
    );
  }

  if (extraType === 'noball') {
    if (runsBatter > 0) {
      const runWord = runsBatter === 1 ? '1 run' : `${runsBatter} runs`;
      return pickTemplate(
        [
          `No-ball from ${bowler} and ${batter} punishes it for ${runWord} plus the extra!`,
          `${bowler} oversteps and ${batter} makes full use, picking up ${runWord}!`,
          `Double trouble for ${bowler} — no-ball slapped away by ${batter} for ${runWord}.`,
          `Front foot over the line from ${bowler}, and ${batter} cashes in for ${runWord}!`,
          `Siren sounds as ${bowler} bowls a no-ball; ${batter} grabs ${runWord} off it.`,
          `Costly overstep from ${bowler} gifts an extra and ${batter} takes ${runWord}.`,
        ],
        seq,
      );
    }
    const extraWord = runsExtras === 1 ? '1 extra run' : `${runsExtras} extra runs`;
    return pickTemplate(
      [
        `No-ball from ${bowler}, oversteps the popping crease for ${extraWord}.`,
        `The umpire calls a no-ball on ${bowler}, adding ${extraWord} to the total.`,
        `Frustrating slip from ${bowler} — front foot over the line for ${extraWord}.`,
        `Freebie coming up after ${bowler} oversteps and concedes ${extraWord}.`,
        `Siren rings out! ${bowler} delivers a no-ball worth ${extraWord}.`,
        `${bowler} drifts past the crease line, gifting ${extraWord} on a no-ball.`,
      ],
      seq,
    );
  }

  if (extraType === 'bye' || extraType === 'legbye') {
    const label = extraType === 'legbye' ? 'leg bye' : 'bye';
    const unit = runsExtras === 1 ? label : `${label}s`;
    return pickTemplate(
      [
        `${batter} and partner alertly scamper ${runsExtras} ${unit} off ${bowler}.`,
        `Smart running steals ${runsExtras} ${unit} off that delivery from ${bowler}.`,
        `Missed connection, but ${batter} still collects ${runsExtras} ${unit} against ${bowler}.`,
        `Quick call and ${runsExtras} ${unit} added off ${bowler}'s delivery.`,
        `Sharp awareness at the crease turns ${bowler}'s ball into ${runsExtras} ${unit}.`,
        `They hustle across safely for ${runsExtras} ${unit} off ${bowler}.`,
      ],
      seq,
    );
  }

  if (runsBatter === 6) {
    return pickTemplate(
      [
        `Massive SIX! ${batter} launches ${bowler} high over the boundary rope!`,
        `Gone all the way! ${batter} hammers ${bowler} deep into the stands for six!`,
        `Pure timing from ${batter} — deposits ${bowler} clean over the boundary for six!`,
        `What a clean strike! ${batter} sends ${bowler} soaring into the crowd!`,
        `Maximum! ${batter} clears the front leg and launches ${bowler} out of reach!`,
        `Electric hit from ${batter}, smashing ${bowler} for a towering six!`,
      ],
      seq,
    );
  }

  if (runsBatter === 4) {
    return pickTemplate(
      [
        `Crisp FOUR! ${batter} threads ${bowler} cleanly to the boundary.`,
        `Cracking shot! ${batter} pierces the gap off ${bowler} for four runs.`,
        `Textbook drive from ${batter}, racing away to the boundary off ${bowler}!`,
        `Sweetly timed off ${bowler} — ${batter} finds the rope with ease for four.`,
        `No chase needed! ${batter} punches ${bowler} cleanly past the infield for four.`,
        `Elegant stroke from ${batter}, steering ${bowler} straight to the boundary.`,
      ],
      seq,
    );
  }

  if (runsBatter === 3) {
    return pickTemplate(
      [
        `Superb placement from ${batter}, pushing ${bowler} into the deep for three runs.`,
        `Great running! ${batter} sprints back for a well-earned three off ${bowler}.`,
        `${batter} whips ${bowler} into open grass and they hustle through for three.`,
        `Three fluent runs taken by ${batter} off ${bowler} with crisp footwork.`,
        `Deep fielder cuts it off, so ${batter} collects three busy runs off ${bowler}.`,
        `Relentless running between the wickets nets ${batter} three off ${bowler}.`,
      ],
      seq,
    );
  }

  if (runsBatter === 2) {
    return pickTemplate(
      [
        `Tidy double! ${batter} works ${bowler} into the gap and sprints back for two.`,
        `${batter} pushes ${bowler} square of the wicket for a comfortable pair of runs.`,
        `Quick call for two — ${batter} keeps the scoreboard ticking off ${bowler}.`,
        `Good placement off ${bowler} lets ${batter} collect two sharp runs.`,
        `${batter} leans into ${bowler} and turns a soft gap into two runs.`,
        `Smart running turns that push off ${bowler} into two runs for ${batter}.`,
      ],
      seq,
    );
  }

  if (runsBatter === 1) {
    return pickTemplate(
      [
        `${batter} rotates strike smoothly with a quick single off ${bowler}.`,
        `Soft hands from ${batter}, tapping ${bowler} into space for one run.`,
        `Smart cricket — ${batter} glides ${bowler} away and takes an easy single.`,
        `Busy batting from ${batter}, nudging ${bowler} to keep the strike moving.`,
        `${batter} clips ${bowler} cleanly through mid-wicket for a brisk single.`,
        `One run added as ${batter} steers ${bowler} neatly into the gap.`,
      ],
      seq,
    );
  }

  return pickTemplate(
    [
      `Dot ball — ${bowler} hits a disciplined length against ${batter}.`,
      `Tight stuff from ${bowler}, keeping ${batter} quiet on that delivery.`,
      `Straight to the fielder — ${batter} can't beat the ring off ${bowler}.`,
      `Solid defence from ${batter} as ${bowler} builds pressure with a dot.`,
      `Good channel from ${bowler}, giving ${batter} zero room to free the arms.`,
      `Play and a miss — ${bowler} zips one sharply past ${batter}.`,
    ],
    seq,
  );
}

export function createLlmCommentaryGenerator(config: {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fallbackModels?: ReadonlyArray<string>;
  fallbackProvider?: LlmFallbackProviderConfig;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
}): CommentaryGeneratorFn {
  return async (delivery: SingleDeliveryInput): Promise<string> => {
    const content = await completeChat({
      provider: config.provider,
      apiKey: config.apiKey,
      model: config.model,
      temperature: 0.4,
      maxTokens: COMMENTARY_MAX_TOKENS,
      timeoutMs: config.timeoutMs ?? DEFAULT_COMMENTARY_TIMEOUT_MS,
      priority: 'low',
      fallbackModels: config.fallbackModels,
      fallbackProvider: config.fallbackProvider,
      logger: config.logger,
      systemPrompt: COMMENTARY_SYSTEM_PROMPT,
      userContent: JSON.stringify(toCompactDeliveryPayload(delivery)),
    });
    return content;
  };
}

export interface CommentaryServiceOptions {
  pool: QueryExecutor;
  generator?: CommentaryGeneratorFn;
  publishCommentary?: (frame: CommentaryFrame) => Promise<void>;
  hasActiveAudience?: (matchId: string) => Promise<boolean>;
  timeoutMs?: number;
  logger?: {
    debug?: (obj: Record<string, unknown>, msg: string) => void;
    warn: (obj: Record<string, unknown>, msg: string) => void;
    error: (obj: Record<string, unknown>, msg: string) => void;
  };
}

export class CommentaryService {
  private readonly pool: QueryExecutor;
  private readonly generator?: CommentaryGeneratorFn;
  private readonly publishCommentary?: (frame: CommentaryFrame) => Promise<void>;
  private readonly hasActiveAudience?: (matchId: string) => Promise<boolean>;
  private readonly timeoutMs: number;
  private readonly logger?: CommentaryServiceOptions['logger'];

  constructor(options: CommentaryServiceOptions) {
    this.pool = options.pool;
    this.generator = options.generator;
    this.publishCommentary = options.publishCommentary;
    this.hasActiveAudience = options.hasActiveAudience;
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
    let shouldCallLlm = Boolean(this.generator);

    if (shouldCallLlm && this.hasActiveAudience) {
      const active = await this.hasActiveAudience(ball.matchId);
      if (!active) {
        shouldCallLlm = false;
        this.logger?.debug?.(
          { matchId: ball.matchId, seq: ball.seq },
          'Skipping commentary LLM because match has no active audience',
        );
      }
    }

    if (shouldCallLlm && this.generator) {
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
        if (err instanceof RateLimitCooldownError) {
          this.logger?.debug?.(
            { err, matchId: ball.matchId, seq: ball.seq },
            'Skipping commentary LLM during low-priority rate-limit cooldown',
          );
        } else {
          this.logger?.warn(
            { err, matchId: ball.matchId, seq: ball.seq },
            'Commentary LLM failed; using deterministic template fallback',
          );
        }
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    }

    if (!commentary) {
      commentary = buildFallbackCommentary(delivery, ball.seq);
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
