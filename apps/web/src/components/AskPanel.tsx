import { useState, type FormEvent } from 'react';
import { ApiError, askMatch } from '../lib/api.js';
import { AlertIcon, SendIcon, SparkleIcon } from './Icons.js';

interface AskPanelProps {
  matchId: string;
}

interface QaItem {
  id: number;
  question: string;
  answer: string;
  isRefusal: boolean;
}

const SUGGESTIONS = [
  'Who is the top scorer?',
  'What is the current score and run rate?',
  'Who has the most wickets?',
  'How many extras have been bowled?',
  'How many wickets fell in over 1?',
] as const;

export function AskPanel({ matchId }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState<QaItem[]>([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextId = items.length + 1;

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || asking) {
      return;
    }
    setError(null);
    setAsking(true);

    try {
      const answer = await askMatch(matchId, trimmed);
      const isRefusal = answer.toLowerCase().includes("don't have enough data");
      setItems((prev) => [...prev, { id: nextId, question: trimmed, answer, isRefusal }]);
      setQuestion('');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.reason ?? err.message);
      } else {
        setError('Unable to reach match analyst. Try again.');
      }
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuestion(question);
  };

  return (
    <section
      aria-label="Ask the Match AI analyst"
      className="flex h-[520px] flex-col rounded-2xl border border-slate-800/80 bg-slate-900/70 lg:h-[min(600px,calc(100vh-14rem))]"
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <SparkleIcon className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-bold text-white">Ask the Match</h2>
        </div>
        <span className="text-[11px] text-slate-400">SQL-grounded · Zero guessing</span>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {items.length === 0 && !asking ? (
          <div className="flex h-full flex-col justify-center">
            <div className="text-center">
              <SparkleIcon className="mx-auto h-8 w-8 text-indigo-400/70" />
              <p className="mt-2 text-sm font-medium text-slate-200">
                Ask anything about live match stats
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Answers come strictly from stored PostgreSQL match data.
              </p>
            </div>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void submitQuestion(s)}
                  className="rounded-full border border-slate-700 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-300 transition hover:border-indigo-400/60 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ul className="space-y-3">
            {items.map((item) => (
              <li key={item.id} className="animate-fade-in space-y-1.5">
                <div className="flex justify-end">
                  <p className="max-w-[85%] rounded-2xl rounded-tr-sm bg-indigo-500/20 px-3.5 py-2 text-sm text-indigo-100 ring-1 ring-inset ring-indigo-500/30">
                    {item.question}
                  </p>
                </div>
                <div className="flex justify-start">
                  <p
                    className={`max-w-[90%] rounded-2xl rounded-tl-sm px-3.5 py-2 text-sm leading-relaxed ${
                      item.isRefusal
                        ? 'border border-amber-500/30 bg-amber-500/10 text-amber-200'
                        : 'bg-slate-800 text-slate-100'
                    }`}
                  >
                    {item.answer}
                  </p>
                </div>
              </li>
            ))}
            {asking && (
              <li className="flex justify-start" aria-busy="true">
                <div className="flex items-center gap-1.5 rounded-2xl bg-slate-800 px-3.5 py-2.5 text-xs text-slate-400">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" />
                  Querying match snapshot…
                </div>
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="border-t border-slate-800/80 p-3">
        {error && (
          <div
            role="alert"
            className="mb-2.5 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <label htmlFor="ask-input" className="sr-only">
            Ask a question about the match
          </label>
          <input
            id="ask-input"
            type="text"
            maxLength={300}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="e.g. Who is the top scorer?"
            className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus-visible:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/40"
          />
          <button
            type="submit"
            disabled={asking || !question.trim()}
            aria-label="Ask question"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500 text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          >
            <SendIcon />
          </button>
        </form>
      </div>
    </section>
  );
}
