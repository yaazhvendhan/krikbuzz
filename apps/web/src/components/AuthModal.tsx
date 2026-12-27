import type { AuthResponse } from '@krikbuzz/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, loginUser, signupUser } from '../lib/api.js';
import { AlertIcon, CloseIcon } from './Icons.js';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'signup';
  onClose: () => void;
  onAuthenticated: (auth: AuthResponse) => void;
}

export function AuthModal({
  open,
  initialMode = 'login',
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setMode(initialMode);
    setError(null);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, initialMode, onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (mode === 'signup') {
        nameInputRef.current?.focus();
      } else {
        emailInputRef.current?.focus();
      }
    }, 10);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, mode]);

  if (!open) {
    return null;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const auth =
        mode === 'login'
          ? await loginUser({ email, password })
          : await signupUser({ email, password, name });
      setPassword('');
      onAuthenticated(auth);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.reason ? `${err.message}: ${err.reason}` : err.message);
      } else {
        setError('Unable to reach server. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-sm rounded-lg border border-[#E2E8F0] bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 id="auth-modal-title" className="text-lg font-bold text-[#111827]">
            {mode === 'login' ? 'Sign in to Krikbuzz' : 'Create fan account'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="rounded-md p-1.5 text-[#52606D] transition hover:bg-slate-100 hover:text-[#111827] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]"
          >
            <CloseIcon />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="Authentication mode"
          className="mt-4 grid grid-cols-2 border-b border-[#E2E8F0]"
        >
          {(['login', 'signup'] as const).map((tab) => {
            const active = mode === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setMode(tab);
                  setError(null);
                }}
                className={`border-b-2 px-3 py-2 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270] ${
                  active
                    ? 'border-[#009270] text-[#007A5E]'
                    : 'border-transparent text-[#52606D] hover:text-[#111827]'
                }`}
              >
                {tab === 'login' ? 'Login' : 'Sign Up'}
              </button>
            );
          })}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3.5">
          {mode === 'signup' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-semibold text-[#334155]">
                Display name
              </label>
              <input
                ref={nameInputRef}
                id="auth-name"
                type="text"
                required
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Priya Sharma"
                className="mt-1 w-full rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#111827] placeholder:text-slate-400 focus-visible:border-[#009270] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]/25"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-semibold text-[#334155]">
              Email
            </label>
            <input
              ref={emailInputRef}
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@krikbuzz.live"
              className="mt-1 w-full rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#111827] placeholder:text-slate-400 focus-visible:border-[#009270] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]/25"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-semibold text-[#334155]">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={mode === 'signup' ? 6 : 1}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'signup' ? 'At least 6 characters' : '••••••••'}
              className="mt-1 w-full rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#111827] placeholder:text-slate-400 focus-visible:border-[#009270] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]/25"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#991B1B]"
            >
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-[#009270] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#007A5E] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270] focus-visible:ring-offset-2"
          >
            {submitting
              ? mode === 'login'
                ? 'Signing in…'
                : 'Creating account…'
              : mode === 'login'
                ? 'Sign In'
                : 'Create Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
