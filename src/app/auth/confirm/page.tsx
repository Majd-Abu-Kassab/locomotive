'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { EmailOtpType } from '@supabase/supabase-js';
import { useSupabase } from '@/contexts/SupabaseContext';
import { safeNext } from '@/lib/safeNext';
import {
    AuthShell, AuthCard, SubmitButton, ArrowLeft, ArrowRight, authStyles as s,
} from '@/components/auth/AuthShell';

// Password reset emails link here:
//   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password
// (set in Supabase → Authentication → Email Templates → Reset Password).
// - A token hash needs nothing saved in the browser that asked for the email, so the
//   link works on another device or in an email app's own browser. The older
//   /auth/callback?code= link didn't.
// - The link is only used when the student presses Continue. Some email services open
//   every link in an email to scan it, which would use up a link that worked on load.
export default function ConfirmEmailLinkPage() {
    const supabase = useSupabase();
    const [state, setState] = useState<'ready' | 'busy' | 'failed'>('ready');

    const handleContinue = async (e: React.FormEvent) => {
        e.preventDefault();
        const params = new URLSearchParams(window.location.search);
        const tokenHash = params.get('token_hash');
        const type = params.get('type') as EmailOtpType | null;
        if (!tokenHash || !type) { setState('failed'); return; }

        setState('busy');
        const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
        if (error) { setState('failed'); return; }
        // A full load, so the server and the app both start from the new session.
        window.location.replace(safeNext(params.get('next')));
    };

    return (
        <AuthShell prompt="Remembered it?" link={{ href: '/login', label: 'Sign in' }}>
            {state === 'failed' ? (
                <AuthCard
                    eyebrow="Password help"
                    title={<>This link has <em>expired</em></>}
                    sub="Password reset links work once and for 1 hour. Request a new one to continue."
                >
                    <div className={s.actions}>
                        <Link href="/login" className={s.back}><ArrowLeft /> Sign in</Link>
                        <Link href="/forgot-password" className={s.go}>New link<ArrowRight /></Link>
                    </div>
                </AuthCard>
            ) : (
                <AuthCard eyebrow="Password help" title={<>Reset your <em>password</em></>} sub="Press Continue to choose a new password.">
                    <form onSubmit={handleContinue} noValidate>
                        <SubmitButton loading={state === 'busy'} loadingLabel="Checking the link…">Continue</SubmitButton>
                    </form>
                </AuthCard>
            )}
        </AuthShell>
    );
}
