'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { LogoMark } from './ui';

const MIN_PASSWORD = 10;

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const id = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isSignup = mode === 'signup';

  // Already signed in? Go straight to the app.
  useEffect(() => {
    let cancelled = false;
    api
      .me(false)
      .then(() => {
        if (!cancelled) router.replace('/');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError('Enter a valid email address.');
      return;
    }
    if (isSignup && password.length < MIN_PASSWORD) {
      setError(`Your password needs at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }
    setBusy(true);
    try {
      if (isSignup) await api.signup(trimmed, password);
      else await api.login(trimmed, password);
      router.replace('/');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'bad_credentials' || (!isSignup && err.status === 401)) {
          setError("That email and password don't match an account.");
        } else if (err.code === 'email_taken') {
          setError('An account with this email already exists. Sign in instead.');
        } else if (err.code === 'too_many_attempts') {
          setError(err.message || 'Too many attempts. Please wait a few minutes and try again.');
        } else {
          setError(err.message);
        }
      } else {
        setError(errorMessage(err));
      }
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoMark className="h-10 w-10" />
          <h1 className="mt-4 text-xl font-semibold tracking-tight text-stone-900">
            {isSignup ? 'Create your account' : 'Sign in'}
          </h1>
          <p className="mt-1 text-sm text-stone-600">
            Ask questions about your documents and see the exact words behind every answer.
          </p>
        </div>

        <form
          onSubmit={onSubmit}
          noValidate
          className="space-y-4 rounded-xl border border-stone-200 bg-white p-6 shadow-sm"
        >
          <div>
            <label htmlFor={`${id}-email`} className="block text-sm font-medium text-stone-800">
              Email
            </label>
            <input
              id={`${id}-email`}
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-base text-stone-900 shadow-xs placeholder:text-stone-400 focus:border-accent-600 focus:ring-2 focus:ring-accent-100 focus:outline-none sm:text-sm"
            />
          </div>
          <div>
            <div className="flex items-baseline justify-between">
              <label htmlFor={`${id}-password`} className="block text-sm font-medium text-stone-800">
                Password
              </label>
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                className="text-xs font-medium text-stone-500 hover:text-stone-800"
                aria-controls={`${id}-password`}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            <input
              id={`${id}-password`}
              type={showPassword ? 'text' : 'password'}
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              required
              minLength={isSignup ? MIN_PASSWORD : undefined}
              aria-describedby={isSignup ? `${id}-pw-hint` : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-base text-stone-900 shadow-xs focus:border-accent-600 focus:ring-2 focus:ring-accent-100 focus:outline-none sm:text-sm"
            />
            {isSignup && (
              <p id={`${id}-pw-hint`} className="mt-1 text-xs text-stone-500">
                At least {MIN_PASSWORD} characters.
              </p>
            )}
          </div>

          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="flex w-full items-center justify-center rounded-lg bg-accent-700 px-4 py-2.5 text-sm font-medium text-white shadow-xs hover:bg-accent-800 disabled:opacity-60"
          >
            {busy ? (isSignup ? 'Creating account…' : 'Signing in…') : isSignup ? 'Create account' : 'Sign in'}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-stone-600">
          {isSignup ? (
            <>
              Already have an account?{' '}
              <Link href="/login" className="font-medium text-accent-700 hover:underline">
                Sign in
              </Link>
            </>
          ) : (
            <>
              New here?{' '}
              <Link href="/signup" className="font-medium text-accent-700 hover:underline">
                Create an account
              </Link>
            </>
          )}
        </p>
        <p className="mt-3 text-center text-xs text-stone-500">
          Your documents are private to your account. Nobody else can see them.
        </p>
      </div>
    </main>
  );
}
