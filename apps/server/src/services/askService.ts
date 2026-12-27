import type { QueryExecutor } from '../db/pool.js';
import { completeChat, type LlmFallbackProviderConfig } from './llmClient.js';
import { computeMatchStatsSnapshot, type MatchStatsSnapshot } from './matchStats.js';
import type { LlmProvider } from './moderationService.js';

export const ASK_REFUSAL_MESSAGE = "I don't have enough data from this match to answer that.";

export type AskLlmFn = (snapshot: MatchStatsSnapshot, question: string) => Promise<string>;

const ASK_SYSTEM_PROMPT = [
  "You are Krikbuzz Live's grounded match analyst.",
  "Answer the user's question using ONLY facts explicitly present in the provided MatchStatsSnapshot JSON.",
  'NEVER invent statistics, career records, weather, pitch reports, stadium names, coach names, umpires, historical trivia, or future predictions.',
  `If the question cannot be answered strictly from MatchStatsSnapshot, reply with exactly: "${ASK_REFUSAL_MESSAGE}"`,
  'Respond in plain text only: NO Markdown (**bold**, *italic*, headings), NO citation brackets (【...】), and NO JSON paths.',
  'If no wickets have fallen yet (all bowlers have 0 wickets), say "No wickets have fallen yet in this match." instead of naming a bowler with 0 wickets.',
  'Keep answers concise, factual, and cite exact numbers from the snapshot.',
].join(' ');

export function sanitizeAskAnswer(text: string): string {
  return text
    .replace(/【[^】]*】/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
}

const OUT_OF_SCOPE_PATTERNS =
  /\b(weather|rain|temperature|pitch|stadium|venue|ground|coach|umpire|referee|career|odi|test match|ipl|world cup|history|salary|age|wife|born|who will win|predict|forecast|toss|crowd|ticket)\b/i;

export function answerQuestionFromSnapshot(snapshot: MatchStatsSnapshot, question: string): string {
  const q = question.toLowerCase();

  if (OUT_OF_SCOPE_PATTERNS.test(q) || snapshot.innings.length === 0) {
    return ASK_REFUSAL_MESSAGE;
  }

  // Wickets or runs in a specific over
  const overMatch = q.match(/\bover\s+(\d+)\b/);
  if (overMatch?.[1]) {
    const overNum = Number(overMatch[1]);
    const matchingOvers = snapshot.overs.filter((o) => o.over === overNum);
    if (matchingOvers.length === 0) {
      return ASK_REFUSAL_MESSAGE;
    }
    const parts = matchingOvers.map((o) =>
      q.includes('wicket')
        ? `Innings ${o.innings} over ${o.over}: ${o.wickets} wicket(s)`
        : `Innings ${o.innings} over ${o.over}: ${o.runs} run(s), ${o.wickets} wicket(s)`,
    );
    return parts.join('; ');
  }

  // Top scorer / leading run scorer
  if (q.includes('top scorer') || q.includes('most runs') || q.includes('highest scorer')) {
    const top = [...snapshot.batters].sort((a, b) => b.runs - a.runs)[0];
    if (!top) {
      return ASK_REFUSAL_MESSAGE;
    }
    return `${top.name} is the top scorer with ${top.runs} runs off ${top.balls} balls (SR ${top.strikeRate}).`;
  }

  // Most wickets / leading bowler
  if (q.includes('most wickets') || q.includes('top bowler') || q.includes('leading wicket')) {
    const top = [...snapshot.bowlers].sort((a, b) =>
      b.wickets !== a.wickets ? b.wickets - a.wickets : a.economy - b.economy,
    )[0];
    if (!top) {
      return ASK_REFUSAL_MESSAGE;
    }
    if (top.wickets === 0) {
      return 'No wickets have fallen yet in this match.';
    }
    return `${top.name} leads the bowling with ${top.wickets} wicket(s) for ${top.runsConceded} runs in ${top.overs} overs (econ ${top.economy}).`;
  }

  // Extras
  if (q.includes('extra') || q.includes('wide') || q.includes('noball') || q.includes('no-ball')) {
    const totalExtras = snapshot.innings.reduce((acc, i) => acc + i.extrasBreakdown.total, 0);
    const totalWides = snapshot.innings.reduce((acc, i) => acc + i.extrasBreakdown.wide, 0);
    const totalNoBalls = snapshot.innings.reduce((acc, i) => acc + i.extrasBreakdown.noball, 0);
    return `Extras total ${totalExtras} (${totalWides} wides, ${totalNoBalls} no-balls).`;
  }

  // Score / run rate / total runs
  if (q.includes('score') || q.includes('run rate') || q.includes('total runs')) {
    const parts = snapshot.innings.map(
      (i) =>
        `Innings ${i.innings}: ${i.runs}/${i.wickets} in ${i.overs} overs (RR ${i.runRate}${i.target ? `, target ${i.target}` : ''})`,
    );
    return parts.join(' | ');
  }

  return ASK_REFUSAL_MESSAGE;
}

export function createLlmAskFn(config: {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fallbackModels?: ReadonlyArray<string>;
  fallbackProvider?: LlmFallbackProviderConfig;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
}): AskLlmFn {
  return async (snapshot: MatchStatsSnapshot, question: string): Promise<string> => {
    return completeChat({
      provider: config.provider,
      apiKey: config.apiKey,
      model: config.model,
      temperature: 0,
      maxTokens: 600,
      timeoutMs: config.timeoutMs ?? 4000,
      priority: 'high',
      fallbackModels: config.fallbackModels,
      fallbackProvider: config.fallbackProvider,
      logger: config.logger,
      systemPrompt: ASK_SYSTEM_PROMPT,
      userContent: JSON.stringify({
        matchStatsSnapshot: snapshot,
        question,
      }),
    });
  };
}

export interface AskServiceOptions {
  pool: QueryExecutor;
  llmAsk?: AskLlmFn;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
  };
}

export class AskService {
  private readonly pool: QueryExecutor;
  private readonly llmAsk?: AskLlmFn;
  private readonly logger?: AskServiceOptions['logger'];

  constructor(options: AskServiceOptions) {
    this.pool = options.pool;
    this.llmAsk = options.llmAsk;
    this.logger = options.logger;
  }

  async ask(matchId: string, question: string): Promise<string | null> {
    const snapshot = await computeMatchStatsSnapshot(this.pool, matchId);
    if (!snapshot) {
      return null;
    }

    if (this.llmAsk) {
      try {
        const raw = await this.llmAsk(snapshot, question);
        const answer = sanitizeAskAnswer(raw);
        return answer || ASK_REFUSAL_MESSAGE;
      } catch (err) {
        this.logger?.warn({ err, matchId }, 'Ask LLM failed; falling back to snapshot answerer');
      }
    }

    return answerQuestionFromSnapshot(snapshot, question);
  }
}
