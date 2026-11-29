'use client';

import { useEffect, useRef, useState } from 'react';
import Script from 'next/script';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useTheme } from '@/contexts/ThemeContext';

// The login screen is the client's sign-in widget (public/embed/signin/,
// built by scripts/build-signin.mjs). It draws the whole screen and doesn't
// sign anyone in itself: it fires "locomotive:login" / "locomotive:google",
// and this page does the signing in and reports problems back to it.

interface LoginWidget {
    root: ShadowRoot;
    error: (message?: string) => void;
    reset: () => void;
}
declare global {
    interface Window {
        LocoSignin?: { mount: (host: HTMLElement) => void };
        LocomotiveLogin?: LoginWidget;
    }
}

type Notice = { type: 'error' | 'info'; text: string };

// Messages the auth flow redirects here with (expired reset/callback link,
// inactivity logout, signed in elsewhere). Read once, then removed from the
// address so they don't come back on refresh.
function takeNotice(): Notice | null {
    const params = new URLSearchParams(window.location.search);
    const err = params.get('error');
    const reason = params.get('reason');
    let notice: Notice | null = null;
    if (err === 'auth_failed') {
        notice = { type: 'error', text: 'That sign-in or password reset link is invalid or has expired. Please request a new one.' };
    } else if (reason === 'session_expired') {
        notice = { type: 'info', text: 'You were signed out due to inactivity. Please sign in again.' };
    } else if (reason === 'signed_in_elsewhere') {
        notice = { type: 'info', text: 'You were signed out because your account was signed in on another device.' };
    }
    if (notice) window.history.replaceState(null, '', window.location.pathname);
    return notice;
}

/** Shows a message in the widget's message box without touching the form. */
function showNotice(notice: Notice) {
    const box = window.LocomotiveLogin?.root.getElementById('login-alert');
    const text = box?.querySelector('span');
    if (!box || !text) return;
    text.textContent = notice.text;
    box.classList.toggle('info', notice.type === 'info');
    box.hidden = false;
}

/** A sign-in problem: the widget shows it, clears the password and resets the button. */
function showError(message: string) {
    window.LocomotiveLogin?.root.getElementById('login-alert')?.classList.remove('info');
    window.LocomotiveLogin?.error(message);
}

function friendlyError(message: string) {
    if (message === 'Invalid login credentials') return 'Wrong email or password. Please try again.';
    if (message === 'Email not confirmed') return 'Please confirm your email first: open the link we sent you, then sign in.';
    return message;
}

export default function LoginPage() {
    const router = useRouter();
    const { signIn, signInWithGoogle } = useAuth();
    // The widget follows the app's light/dark theme through this attribute on
    // its host element (see the dark rules in scripts/build-signin.mjs).
    const { theme, toggleTheme } = useTheme();
    const hostRef = useRef<HTMLDivElement>(null);
    const notice = useRef<Notice | null>(null);
    const [scriptReady, setScriptReady] = useState(false);
    const [scriptFailed, setScriptFailed] = useState(false);

    useEffect(() => { notice.current = takeNotice(); }, []);

    // Draw the widget once its script is loaded (also when coming back to this page).
    useEffect(() => {
        if (!scriptReady || !hostRef.current || !window.LocoSignin) return;
        window.LocoSignin.mount(hostRef.current);
        if (notice.current) showNotice(notice.current);
    }, [scriptReady]);

    // Its light/dark switch: change the app's theme, and keep the button's
    // pressed state in step (the widget's colours follow data-theme below).
    useEffect(() => {
        const onToggle = () => toggleTheme();
        document.addEventListener('locomotive:theme', onToggle);
        return () => document.removeEventListener('locomotive:theme', onToggle);
    }, [toggleTheme]);
    useEffect(() => {
        if (!scriptReady) return;
        hostRef.current?.shadowRoot?.querySelectorAll('.thm')
            .forEach(b => b.setAttribute('aria-pressed', String(theme === 'dark')));
    }, [scriptReady, theme]);

    // Sign in when the widget asks.
    useEffect(() => {
        const onLogin = async (e: Event) => {
            const { email, password } = (e as CustomEvent<{ email: string; password: string }>).detail;
            try {
                const { error } = await signIn(email, password);
                if (error) showError(friendlyError(error.message));
                else router.push('/dashboard');
            } catch {
                showError('Something went wrong. Please try again.');
            }
        };
        const onGoogle = async () => {
            try {
                const { error } = await signInWithGoogle();
                if (error) showError(error.message);
            } catch {
                showError('Something went wrong. Please try again.');
            }
        };
        document.addEventListener('locomotive:login', onLogin);
        document.addEventListener('locomotive:google', onGoogle);
        return () => {
            document.removeEventListener('locomotive:login', onLogin);
            document.removeEventListener('locomotive:google', onGoogle);
        };
    }, [signIn, signInWithGoogle, router]);

    return (
        <div style={{ minHeight: '100dvh', background: theme === 'dark' ? '#0E0A26' : '#fff' }}>
            <Script
                src="/embed/signin/signin.js"
                strategy="afterInteractive"
                onReady={() => setScriptReady(true)}
                onError={() => setScriptFailed(true)}
            />
            <div ref={hostRef} data-theme={theme} />
            {scriptFailed && (
                <p style={{ padding: 24, color: theme === 'dark' ? '#ECE9F8' : '#1B1440', fontFamily: 'system-ui, sans-serif' }}>
                    The sign-in page didn’t load. Check your connection and refresh the page.
                </p>
            )}
        </div>
    );
}
