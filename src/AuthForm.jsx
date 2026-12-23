import { useState } from 'react';
import { api } from './api.js';
import Field from './Field.jsx';

const COPY = {
  'sign-in': {
    title: 'We kept your seat.',
    action: 'Sign in',
    busy: 'Signing in…',
    question: 'New here?',
    other: 'Create an account',
    href: '#sign-up',
  },
  'sign-up': {
    title: 'There’s a seat for you.',
    action: 'Create account',
    busy: 'Creating account…',
    question: 'Already have an account?',
    other: 'Sign in',
    href: '#sign-in',
  },
};

export default function AuthForm({ mode, initialError, notice, onSignedIn }) {
  const signingUp = mode === 'sign-up';
  const copy = COPY[mode];
  const [failure, setFailure] = useState({ error: initialError });
  const [sentTo, setSentTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setFailure({});
    try {
      const { user, confirmEmail } = await api(`/${mode}`, Object.fromEntries(new FormData(form)));
      if (confirmEmail) setSentTo(confirmEmail);
      else onSignedIn(user);
    } catch (problem) {
      setFailure(problem);
      setBusy(false);
      const firstField = Object.keys(problem.fields ?? {})[0];
      if (firstField) form.elements[firstField].focus();
    }
  }

  if (sentTo) {
    return (
      <section className="panel" role="status">
        <h1>Check your email.</h1>
        <p>We sent a link to {sentTo}. Open it to confirm your account.</p>
        <p>
          Already confirmed or have an account? <a href="#sign-in">Sign in</a>
        </p>
      </section>
    );
  }

  return (
    <form className="panel" onSubmit={submit}>
      <h1>{copy.title}</h1>
      {notice && <p role="status">{notice}</p>}
      {failure.error && <p className="alert" role="alert">{failure.error}</p>}
      {signingUp && (
        <Field label="Name" name="name" autoComplete="name" maxLength={80} error={failure.fields?.name} />
      )}
      <Field label="Email" name="email" type="email" autoComplete="email" maxLength={254} error={failure.fields?.email} />
      <Field
        label="Password"
        name="password"
        type={showPassword ? 'text' : 'password'}
        autoComplete={signingUp ? 'new-password' : 'current-password'}
        minLength={signingUp ? 8 : undefined}
        maxLength={72}
        hint={signingUp ? 'At least 8 characters.' : undefined}
        error={failure.fields?.password}
      >
        <button
          type="button"
          className="reveal"
          aria-label={showPassword ? 'Hide password' : 'Show password'}
          onClick={() => setShowPassword(!showPassword)}
        >
          {showPassword ? 'Hide' : 'Show'}
        </button>
      </Field>
      <button disabled={busy}>{busy ? copy.busy : copy.action}</button>
      <p>
        {copy.question} <a href={copy.href}>{copy.other}</a>
      </p>
    </form>
  );
}
