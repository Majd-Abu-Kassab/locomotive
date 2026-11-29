'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import {
    AuthShell, AuthCard, AuthAlert, AuthField, PasswordInput, SubmitButton, DoneMark, ArrowLeft, ArrowRight, icons, authStyles as s,
} from '@/components/auth/AuthShell';

export default function ResetPasswordPage() {
    const router = useRouter();
    const { user, loading: authLoading, updatePassword } = useAuth();
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [done, setDone] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        if (password.length < 6) {
            setErrors({ password: 'Use at least 6 characters.' });
            return;
        }
        if (password !== confirm) {
            setErrors({ confirm: 'The two passwords don’t match.' });
            return;
        }

        setLoading(true);
        const { error } = await updatePassword(password);
        setLoading(false);

        if (error) {
            setError(error.message);
        } else {
            setDone(true);
            // The recovery session is now a full session — send them into the app.
            setTimeout(() => router.replace('/dashboard'), 1500);
        }
    };

    return (
        <AuthShell prompt="Remembered it?" link={{ href: '/login', label: 'Sign in' }}>
            {authLoading ? (
                <AuthCard eyebrow="Password help" title={<>One <em>moment</em></>}>
                    <div className={s.loading}><span className={s.spin} aria-label="Loading" /></div>
                </AuthCard>
            ) : done ? (
                <AuthCard eyebrow="All set" title={<>Password <em>updated</em></>} sub="Taking you to your dashboard…">
                    <DoneMark />
                </AuthCard>
            ) : !user ? (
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
                <AuthCard eyebrow="Password help" title={<>Choose a new <em>password</em></>} sub="Use at least 6 characters.">
                    {error && <AuthAlert>{error}</AuthAlert>}
                    <form onSubmit={handleSubmit} noValidate>
                        <AuthField id="password" label="New password" icon={icons.lock} error={errors.password}>
                            <PasswordInput
                                id="password" autoComplete="new-password" placeholder="At least 6 characters" value={password}
                                onChange={e => { setPassword(e.target.value); setErrors({}); }}
                                aria-invalid={!!errors.password} disabled={loading}
                            />
                        </AuthField>
                        <AuthField id="confirm" label="Confirm new password" icon={icons.lock} error={errors.confirm}>
                            <PasswordInput
                                id="confirm" autoComplete="new-password" placeholder="Type it again" value={confirm}
                                onChange={e => { setConfirm(e.target.value); setErrors({}); }}
                                aria-invalid={!!errors.confirm} disabled={loading}
                            />
                        </AuthField>
                        <SubmitButton loading={loading} loadingLabel="Saving…">Update password</SubmitButton>
                    </form>
                </AuthCard>
            )}
        </AuthShell>
    );
}
