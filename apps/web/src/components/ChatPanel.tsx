import type { AuthUser, ChatMessage } from '@krikbuzz/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, postChatMessage } from '../lib/api.js';
import { formatRelativeTime } from '../lib/ballFormat.js';
import { AlertIcon, ChatIcon, SendIcon } from './Icons.js';

interface ChatPanelProps {
  matchId: string;
  messages: ChatMessage[];
  loading: boolean;
  error: string | null;
  user: AuthUser | null;
  token: string | null;
  onRequireAuth: () => void;
  onMessageSent: (message: ChatMessage) => void;
  onRetry: () => void;
}

const MAX_CHAT_LENGTH = 300;

export function ChatPanel({
  matchId,
  messages,
  loading,
  error,
  user,
  token,
  onRequireAuth,
  onMessageSent,
  onRetry,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [banner, setBanner] = useState<{ kind: 'warning' | 'error'; text: string } | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [cooldownSeconds]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || !token) {
      onRequireAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    if (cooldownSeconds > 0) {
      return;
    }
    setBanner(null);
    setSending(true);

    try {
      const message = await postChatMessage(matchId, token, trimmed);
      setText('');
      onMessageSent(message);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setCooldownSeconds(Math.max(1, err.retryAfterSeconds ?? 5));
        } else if (err.status === 422) {
          setBanner({
            kind: 'error',
            text: err.reason
              ? `Blocked by moderation: ${err.reason}`
              : 'Message blocked by moderation.',
          });
        } else if (err.status === 401) {
          setBanner({ kind: 'warning', text: 'Please sign in again to chat.' });
          onRequireAuth();
        } else {
          setBanner({ kind: 'error', text: err.reason ?? err.message });
        }
      } else {
        setBanner({ kind: 'error', text: 'Failed to send message. Please try again.' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label="Moderated fan chat"
      className="flex h-[520px] flex-col rounded-2xl border border-slate-800/80 bg-slate-900/70 lg:h-[min(600px,calc(100vh-14rem))]"
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <ChatIcon className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-bold text-white">Fan Chat</h2>
        </div>
        <span className="text-[11px] text-slate-400">AI moderated · 5 / 10s</span>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {error && (
          <div
            role="alert"
            className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={onRetry}
              className="rounded-lg bg-rose-500/20 px-2 py-1 font-semibold hover:bg-rose-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              Retry
            </button>
          </div>
        )}

        {loading && messages.length === 0 ? (
          <div className="space-y-3" aria-busy="true">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="space-y-1.5">
                <div className="h-3 w-20 animate-pulse rounded bg-slate-800" />
                <div className="h-8 w-3/4 animate-pulse rounded-xl bg-slate-800/70" />
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <ChatIcon className="h-8 w-8 text-slate-600" />
            <p className="mt-2 text-sm font-medium text-slate-300">No messages yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Start the banter! Keep it respectful — AI moderation is active.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {messages.map((msg) => {
              const isMine = user?.id === msg.userId;
              return (
                <li
                  key={msg.id}
                  className={`animate-fade-in flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  <div className="mb-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                    <span className="font-medium text-slate-300">
                      {isMine ? 'You' : msg.userName}
                    </span>
                    <span>{formatRelativeTime(msg.createdAt)}</span>
                  </div>
                  <p
                    className={`max-w-[85%] break-words rounded-2xl px-3.5 py-2 text-sm ${
                      isMine
                        ? 'rounded-tr-sm bg-emerald-500/20 text-emerald-100 ring-1 ring-inset ring-emerald-500/30'
                        : 'rounded-tl-sm bg-slate-800 text-slate-100'
                    }`}
                  >
                    {msg.text}
                  </p>
                </li>
              );
            })}
            <div ref={endRef} />
          </ul>
        )}
      </div>

      <div className="border-t border-slate-800/80 p-3">
        {cooldownSeconds > 0 ? (
          <div
            role="status"
            aria-live="polite"
            className="mb-2.5 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
          >
            <AlertIcon className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="tabular-nums sm:hidden">
              Sending too fast — wait {cooldownSeconds}s to post again.
            </span>
            <span className="tabular-nums hidden sm:inline">
              You&apos;re sending messages too fast — please wait {cooldownSeconds}s before posting
              again.
            </span>
          </div>
        ) : (
          banner && (
            <div
              role="alert"
              className={`mb-2.5 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                banner.kind === 'warning'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              <AlertIcon
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  banner.kind === 'warning' ? 'text-amber-400' : 'text-rose-400'
                }`}
              />
              <span>{banner.text}</span>
            </div>
          )
        )}

        {user ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex items-end gap-2">
            <div className="flex-1">
              <label htmlFor="chat-input" className="sr-only">
                Chat message
              </label>
              <input
                id="chat-input"
                type="text"
                maxLength={MAX_CHAT_LENGTH}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Cheer on the match…"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus-visible:border-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/40"
              />
              <span className="mt-1 block text-right text-[10px] text-slate-500">
                {text.length}/{MAX_CHAT_LENGTH}
              </span>
            </div>
            <button
              type="submit"
              disabled={sending || cooldownSeconds > 0 || !text.trim()}
              aria-label={
                cooldownSeconds > 0
                  ? `Wait ${cooldownSeconds} seconds before sending`
                  : 'Send chat message'
              }
              className="mb-4 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              {cooldownSeconds > 0 ? (
                <span className="tabular-nums text-xs font-bold">{cooldownSeconds}s</span>
              ) : (
                <SendIcon />
              )}
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={onRequireAuth}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            Sign in to join fan chat
          </button>
        )}
      </div>
    </section>
  );
}
