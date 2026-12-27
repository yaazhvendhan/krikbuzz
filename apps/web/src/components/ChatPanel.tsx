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
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const hasScrolledInitiallyRef = useRef(false);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom < 80;
  };

  useEffect(() => {
    if (messages.length === 0) {
      return;
    }
    if (!hasScrolledInitiallyRef.current) {
      hasScrolledInitiallyRef.current = true;
      endRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
      return;
    }
    if (shouldAutoScrollRef.current) {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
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
      shouldAutoScrollRef.current = true;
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
      className="flex min-h-0 flex-1 flex-col lg:h-[min(560px,calc(100dvh-14.5rem))]"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-[#E2E8F0] px-4 py-2.5">
        <h2 className="text-sm font-bold text-[#111827]">Fan Chat</h2>
        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-[#52606D]">
          Moderated
        </span>
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-2"
      >
        {error && (
          <div
            role="alert"
            className="my-2 flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#991B1B]"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={onRetry}
              className="rounded-md bg-white px-2 py-1 font-semibold text-[#DC2626] ring-1 ring-inset ring-red-200 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626]"
            >
              Retry
            </button>
          </div>
        )}

        {loading && messages.length === 0 ? (
          <div className="space-y-3 py-2" aria-busy="true">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="space-y-1.5">
                <div className="h-3 w-20 animate-pulse rounded bg-slate-200" />
                <div className="h-4 w-3/4 animate-pulse rounded bg-slate-100" />
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <ChatIcon className="h-7 w-7 text-slate-400" />
            <p className="mt-2 text-sm font-semibold text-[#111827]">No messages yet</p>
            <p className="mt-1 text-xs text-[#52606D]">
              Start the conversation — keep it friendly and respectful.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {messages.map((msg) => {
              const isMine = user?.id === msg.userId;
              return (
                <li
                  key={msg.id}
                  className={`animate-fade-in py-2 text-sm ${isMine ? 'bg-emerald-50/40 -mx-4 px-4' : ''}`}
                >
                  <div className="flex items-baseline gap-2">
                    <span className={`font-bold ${isMine ? 'text-[#007A5E]' : 'text-[#111827]'}`}>
                      {isMine ? `${msg.userName} (you)` : msg.userName}
                    </span>
                    <span className="tabular-nums text-[11px] text-[#52606D]">
                      {formatRelativeTime(msg.createdAt)}
                    </span>
                  </div>
                  <p className="mt-0.5 break-words leading-snug text-[#334155]">{msg.text}</p>
                </li>
              );
            })}
            <div ref={endRef} />
          </ul>
        )}
      </div>

      <div className="shrink-0 border-t border-[#E2E8F0] bg-[#F8FAFC] p-3">
        {cooldownSeconds > 0 ? (
          <div
            role="status"
            aria-live="polite"
            className="mb-2 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-[#92400E]"
          >
            <AlertIcon className="h-4 w-4 shrink-0 text-[#B45309]" />
            <span className="tabular-nums">
              You&apos;re sending messages too fast — please wait {cooldownSeconds}s before posting
              again.
            </span>
          </div>
        ) : (
          banner && (
            <div
              role="alert"
              className={`mb-2 flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
                banner.kind === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-[#92400E]'
                  : 'border-red-200 bg-red-50 text-[#991B1B]'
              }`}
            >
              <AlertIcon
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  banner.kind === 'warning' ? 'text-[#B45309]' : 'text-[#DC2626]'
                }`}
              />
              <span>{banner.text}</span>
            </div>
          )
        )}

        {user ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex items-start gap-2">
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
                placeholder="Share your thoughts on the match…"
                className="w-full rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#111827] placeholder:text-slate-400 focus-visible:border-[#009270] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]/25"
              />
              <span className="mt-1 block text-right text-[10px] text-[#52606D]">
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
              className="inline-flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-md bg-[#009270] text-white transition hover:bg-[#007A5E] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]"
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
            className="w-full rounded-md border border-[#CBD5E1] bg-white px-4 py-2 text-sm font-semibold text-[#007A5E] transition hover:border-[#009270] hover:bg-emerald-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]"
          >
            Sign in to join fan chat
          </button>
        )}
      </div>
    </section>
  );
}
