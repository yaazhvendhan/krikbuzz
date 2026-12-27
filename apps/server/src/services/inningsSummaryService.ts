import type { InningsSummaryFrame, InningsSummaryRecord } from '@krikbuzz/shared';
import { z } from 'zod';
import type { QueryExecutor } from '../db/pool.js';
import { completeChat, type LlmFallbackProviderConfig } from './llmClient.js';
import { computeMatchStatsSnapshot, type MatchStatsSnapshot } from './matchStats.js';
import type { LlmProvider } from './moderationService.js';

const llmSummarySchema = z.object({
  highlights: z.array(z.string().trim().min(1)).length(3),
});

export type SummaryGeneratorFn = (snapshot: MatchStatsSnapshot) => Promise<string[]>;

export function buildFallbackInningsHighlights(
  snapshot: MatchStatsSnapshot,
  innings: 1 | 2,
): [string, string, string] {
  const inn = snapshot.innings.find((i) => i.innings === innings);
  const topBatter = [...snapshot.batters]
    .filter((b) => b.innings === innings)
    .sort((a, b) => b.runs - a.runs)[0];
  const topBowler = [...snapshot.bowlers]
    .filter((b) => b.innings === innings)
    .sort((a, b) => (b.wickets !== a.wickets ? b.wickets - a.wickets : a.economy - b.economy))[0];

  const h1 = inn
    ? `Innings ${innings} finished at ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`
    : `Innings ${innings} concluded with no recorded deliveries.`;

  const h2 = topBatter
    ? `${topBatter.name} top-scored with ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes).`
    : `No batter totals recorded in innings ${innings}.`;

  const h3 = topBowler
    ? `${topBowler.name} led the attack with ${topBowler.wickets} wicket(s) for ${topBowler.runsConceded} runs in ${topBowler.overs} overs.`
    : `No bowling figures recorded in innings ${innings}.`;

  return [h1, h2, h3];
}

export function createLlmSummaryGenerator(config: {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fallbackModels?: ReadonlyArray<string>;
  fallbackProvider?: LlmFallbackProviderConfig;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
}): SummaryGeneratorFn {
  return async (snapshot: MatchStatsSnapshot): Promise<string[]> => {
    const content = await completeChat({
      provider: config.provider,
      apiKey: config.apiKey,
      model: config.model,
      temperature: 0,
      maxTokens: 600,
      timeoutMs: config.timeoutMs ?? 4000,
      jsonMode: true,
      priority: 'low',
      fallbackModels: config.fallbackModels,
      fallbackProvider: config.fallbackProvider,
      logger: config.logger,
      systemPrompt:
        'Summarize this completed cricket innings into EXACTLY 3 grounded one-sentence highlights using ONLY the provided MatchStatsSnapshot JSON. Never invent facts. Return strict JSON: {"highlights": ["...", "...", "..."]}.',
      userContent: JSON.stringify(snapshot),
    });

    const parsed = llmSummarySchema.parse(JSON.parse(content));
    return parsed.highlights;
  };
}

export interface InningsSummaryServiceOptions {
  pool: QueryExecutor;
  generator?: SummaryGeneratorFn;
  publishSummary?: (frame: InningsSummaryFrame) => Promise<void>;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
    error: (obj: Record<string, unknown>, msg: string) => void;
  };
}

export class InningsSummaryService {
  private readonly pool: QueryExecutor;
  private readonly generator?: SummaryGeneratorFn;
  private readonly publishSummary?: (frame: InningsSummaryFrame) => Promise<void>;
  private readonly logger?: InningsSummaryServiceOptions['logger'];

  constructor(options: InningsSummaryServiceOptions) {
    this.pool = options.pool;
    this.generator = options.generator;
    this.publishSummary = options.publishSummary;
    this.logger = options.logger;
  }

  trigger(matchId: string, cycleId: number, innings: 1 | 2): void {
    void this.generatePersistAndPublish(matchId, cycleId, innings).catch((err: unknown) => {
      this.logger?.error(
        { err, matchId, cycleId, innings },
        'Async innings summary pipeline failed',
      );
    });
  }

  async generatePersistAndPublish(
    matchId: string,
    cycleId: number,
    innings: 1 | 2,
  ): Promise<InningsSummaryRecord | null> {
    const snapshot = await computeMatchStatsSnapshot(this.pool, matchId, { cycleId, innings });
    if (!snapshot) {
      return null;
    }

    let highlights: string[] | null = null;
    if (this.generator) {
      try {
        const parsed = llmSummarySchema.parse({ highlights: await this.generator(snapshot) });
        highlights = parsed.highlights;
      } catch (err) {
        this.logger?.warn(
          { err, matchId, cycleId, innings },
          'Innings summary LLM failed; using deterministic highlights fallback',
        );
      }
    }

    if (!highlights) {
      highlights = buildFallbackInningsHighlights(snapshot, innings);
    }

    const record: InningsSummaryRecord = {
      cycleId,
      innings,
      highlights,
      generatedAt: new Date().toISOString(),
    };

    await this.pool.query(
      `UPDATE matches
       SET innings_summary = COALESCE(innings_summary, '[]'::jsonb) || $1::jsonb
       WHERE id = $2`,
      [JSON.stringify([record]), matchId],
    );

    if (this.publishSummary) {
      await this.publishSummary({
        type: 'innings_summary',
        matchId,
        cycleId,
        innings,
        highlights,
      });
    }

    return record;
  }
}
