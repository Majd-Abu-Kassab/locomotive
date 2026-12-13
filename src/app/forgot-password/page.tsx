'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { AuthError } from '@supabase/supabase-js';
import { useAuth } from '@/contexts/AuthContext';
import {
    AuthShell, AuthCard, AuthAlert, AuthField, SubmitButton, DoneMark, ArrowLeft, icons, authStyles as s, looksLikeEmail,
} from '@/components/auth/AuthShell';

// Supabase's messages, in words a student can act on.
function resetErrorText(error: AuthError): string {
    if (error.code === 'over_email_send_rate_limit' || error.status === 429) {
        return /after \d+ seconds?/.test(error.message)
            ? 'Please wait a minute before asking for another link.'
            : 'Too many reset emails were sent in the last hour. Please try again a little later.';
    }
    if (error.code === 'email_address_not_authorized') {
        return 'We couldn’t send the email just now. Please contact support and we’ll help you in.';
    }
    return error.message;
}

export default function ForgotPasswordPage() {
    const { resetPassword } = useAuth();
    const [email, setEmail] = useState('');
    const [emailError, setEmailError] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [sent, setSent] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        if (!email.trim()) { setEmailError('Enter the email you signed up with.'); return; }
        if (!looksLikeEmail(email)) { setEmailError('That email doesn’t look quite right. Check for a typo?'); return; }
        setLoading(true);

        const { error } = await resetPassword(email.trim());

        setLoading(false);
        if (error) {
            setError(resetErrorText(error));
        } else {
            // Always show success — don't reveal whether an account exists.
            setSent(true);
        }
    };

    return (
        <AuthShell prompt="Remembered it?" link={{ href: '/login', label: 'Sign in' }}>
            {sent ? (
                <AuthCard
                    eyebrow="Password help"
                    title={<>Check your <em>email</em></>}
                    sub={<>If an account exists for <strong>{email.trim()}</strong>, we’ve sent a link to choose a new password. It expires in 1 hour.</>}
                >
                    <DoneMark />
                    <div className={s.actions}>
                        <Link href="/login" className={s.back}><ArrowLeft /> Back to sign in</Link>
                    </div>
                </AuthCard>
            ) : (
                <AuthCard
                    eyebrow="Password help"
                    title={<>Reset your <em>password</em></>}
                    sub="Enter the email you signed up with and we’ll send you a link to choose a new one."
                >
                    {error && <AuthAlert>{error}</AuthAlert>}
                    <form onSubmit={handleSubmit} noValidate>
                        <AuthField id="email" label="Email" icon={icons.mail} error={emailError}>
                            <input
                                id="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck={false}
                                placeholder="you@example.com" value={email}
                                onChange={e => { setEmail(e.target.value); setEmailError(''); }}
                                aria-invalid={!!emailError} disabled={loading}
                            />
                        </AuthField>
                        <SubmitButton loading={loading} loadingLabel="Sending…">Send reset link</SubmitButton>
                    </form>
                </AuthCard>
            )}
        </AuthShell>
    );
}
