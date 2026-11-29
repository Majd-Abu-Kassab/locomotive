'use client';

import { useState, type CSSProperties, type ReactNode, type InputHTMLAttributes } from 'react';
import Link from 'next/link';
import { useTheme } from '@/contexts/ThemeContext';
import styles from './AuthShell.module.css';
import { authFontClasses } from './fonts';

// The account pages around the login screen (sign-up, forgot and reset
// password) in the look of the client's sign-in design: the same left panel
// with the IMAT answer sheet, and the same card, inputs and buttons.

export { styles as authStyles };

const SITE = 'https://thisislocomotive.com';
const NAV = [
    { label: 'Past papers', href: `${SITE}/imat-past-papers/` },
    { label: 'Newsletter', href: `${SITE}/newsletter/` },
    { label: 'Scholarships', href: 'https://italianscholarship.com/', external: true },
];
const SOCIAL = [
    { label: 'Telegram', href: 'https://t.me/thisislocomotive', d: 'M21.4 4.2 2.9 11.3c-1.3.5-1.2 1.3-.2 1.6l4.7 1.5 1.8 5.6c.2.6.4.8.9.8.4 0 .6-.2.9-.5l2.3-2.2 4.7 3.5c.9.5 1.5.2 1.7-.8l3.1-14.6c.3-1.3-.5-1.9-1.4-1.5zM9 14.2l9.4-5.9c.4-.3.8-.1.5.2l-7.7 7-.3 3.2z' },
    { label: 'Instagram', href: 'https://www.instagram.com/thisislocomotive/', d: 'M12 7.3a4.7 4.7 0 1 0 0 9.4 4.7 4.7 0 0 0 0-9.4zm0 7.7a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm4.9-8.9a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2zM12 3.6c2.7 0 3 0 4.1.1 2.7.1 4 1.4 4.1 4.1.1 1.1.1 1.4.1 4.1s0 3-.1 4.1c-.1 2.7-1.4 4-4.1 4.1-1.1.1-1.4.1-4.1.1s-3 0-4.1-.1c-2.7-.1-4-1.4-4.1-4.1-.1-1.1-.1-1.4-.1-4.1s0-3 .1-4.1c.1-2.7 1.4-4 4.1-4.1 1.1-.1 1.4-.1 4.1-.1zM12 2C9.3 2 8.9 2 7.9 2.1 4.2 2.2 2.2 4.2 2.1 7.9 2 8.9 2 9.3 2 12s0 3.1.1 4.1c.1 3.7 2.1 5.7 5.8 5.8 1 .1 1.4.1 4.1.1s3.1 0 4.1-.1c3.7-.1 5.7-2.1 5.8-5.8.1-1 .1-1.4.1-4.1s0-3.1-.1-4.1c-.1-3.7-2.1-5.7-5.8-5.8C15.1 2 14.7 2 12 2z' },
    { label: 'YouTube', href: 'https://www.youtube.com/@thisislocomotive', d: 'M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4a2.5 2.5 0 0 0-1.8 1.8C2 8.8 2 12 2 12s0 3.2.4 4.8a2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8c.4-1.6.4-4.8.4-4.8s0-3.2-.4-4.8zM10 15V9l5.2 3z' },
    { label: 'WhatsApp', href: 'https://www.whatsapp.com/channel/0029VbCik7H4o7qE7vwQJq13', d: 'M12 2a9.9 9.9 0 0 0-8.5 15l-1.4 5 5.1-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1-.7-.3-1.4-.7-2-1.3-.5-.5-1-1.1-1.3-1.7-.1-.2 0-.4.1-.5l.4-.4.2-.4c.1-.1 0-.3 0-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.6.3-.2.2-.8.8-.8 2s.8 2.3.9 2.5c.1.2 1.6 2.5 3.9 3.5 1.5.6 2 .7 2.7.6.4-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.4-.3z' },
    { label: 'Reddit', href: 'https://www.reddit.com/r/IMATexam/', d: 'M22 12.1a2.2 2.2 0 0 0-3.7-1.6 10.8 10.8 0 0 0-5.8-1.8l1-4.6 3.2.7a1.6 1.6 0 1 0 .2-1l-3.6-.8c-.3-.1-.5.1-.6.4l-1.1 5.3a10.8 10.8 0 0 0-5.9 1.8 2.2 2.2 0 1 0-2.4 3.6v.6c0 3.3 3.8 6 8.6 6s8.6-2.7 8.6-6v-.6c.9-.4 1.5-1.2 1.5-2zM7.5 13.6a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 0 1-3.2 0zm8.6 4.1c-1.1.8-2.5 1.2-4.1 1.2s-3-.4-4.1-1.2a.4.4 0 0 1 .5-.6c.9.6 2.2 1 3.6 1s2.7-.4 3.6-1a.4.4 0 1 1 .5.6zm-.3-2.5a1.6 1.6 0 1 1 0-3.2 1.6 1.6 0 0 1 0 3.2z' },
    { label: 'Facebook', href: 'https://www.facebook.com/groups/imat2023', d: 'M13.5 21v-7.6h2.6l.4-3h-3V8.5c0-.9.3-1.5 1.5-1.5h1.6V4.3c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.8v3h2.6V21z' },
];
const LEGAL = [
    { label: 'Privacy', href: `${SITE}/privacy-policy/` },
    { label: 'Community Policy', href: `${SITE}/policy/` },
    { label: 'Contact', href: `${SITE}/contact/` },
];

// The answer sheet from the design: "IMAT" in filled bubbles, the last one gold.
const SHEET = [
    '......................',
    '......................',
    '..ooo.o...o..oo..ooo..',
    '...o..oo.oo.o..o..o...',
    '...o..o.o.o.oooo..o...',
    '...o..o...o.o..o..o...',
    '..ooo.o...o.o..o..G...',
    '......................',
    '......................',
];

const ArrowUpRight = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" /></svg>;
export const ArrowRight = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
export const ArrowLeft = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 18l-6-6 6-6" /></svg>;

/** Field icons, in the design's line style. */
export const icons = {
    mail: <svg className={styles.ic} viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m4 7 8 6 8-6" /></svg>,
    lock: <svg className={styles.ic} viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></svg>,
    user: <svg className={styles.ic} viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" /></svg>,
    calendar: <svg className={styles.ic} viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4" /></svg>,
    clock: <svg className={styles.ic} viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>,
};

/** The light/dark switch, as on the login screen: a moon in light mode, a sun in dark. */
function ThemeSwitch({ className }: { className: string }) {
    const { theme, toggleTheme } = useTheme();
    return (
        <button type="button" className={`${styles.thm} ${className}`} onClick={toggleTheme} aria-label="Dark mode" aria-pressed={theme === 'dark'}>
            {theme === 'dark'
                ? <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
                : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z" /></svg>}
        </button>
    );
}

export function AuthShell({ prompt, link, children }: {
    prompt: string;
    link: { href: string; label: string };
    children: ReactNode;
}) {
    const year = new Date().getFullYear();
    return (
        <main className={`${styles.page} ${authFontClasses}`}>
            <aside className={styles.panel}>
                <div className={styles.ptop}>
                    <a href={`${SITE}/`} aria-label="Locomotive website">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img className={styles.mark} src="/embed/signin/logo.webp" alt="Locomotive" width={159} height={46} />
                    </a>
                    <a className={styles.home} href={`${SITE}/`}>
                        <span className={styles.homeLong}>thisislocomotive.com</span>
                        <span className={styles.homeShort}>Website</span>
                        <ArrowUpRight />
                    </a>
                    {/* phones: the top-right row is hidden, so the switch sits here */}
                    <ThemeSwitch className={styles.thmM} />
                </div>
                <div className={styles.ans} aria-hidden="true">
                    <div className={styles.bubs}>
                        {SHEET.flatMap((row, r) => [...row].map((cell, c) => (
                            <i
                                key={`${r}-${c}`}
                                className={`${styles.bub} ${cell === 'o' ? styles.on : cell === 'G' ? styles.gold : ''}`}
                                style={cell === '.' ? undefined : { '--d': `${(0.35 + c * 0.09 + (r - 2) * 0.045).toFixed(3)}s` } as CSSProperties}
                            />
                        )))}
                    </div>
                    <div className={styles.leg}>
                        <span>Answer sheet · 60 questions</span>
                        <span className={styles.note}>fill in your future ↑</span>
                    </div>
                </div>
                <div className={styles.pbot}>
                    <span className={styles.kick}>Student area</span>
                    <h2 className={styles.headline}>Sixty questions. <i>One seat in Italy.</i></h2>
                </div>
                <div className={styles.pfoot}>
                    <nav className={styles.nav} aria-label="Locomotive website">
                        {NAV.map(n => (
                            <a key={n.label} href={n.href} {...(n.external ? { target: '_blank', rel: 'noopener' } : {})}>
                                {n.label}<ArrowUpRight />
                            </a>
                        ))}
                    </nav>
                    <nav className={styles.soc} aria-label="Locomotive on social media">
                        {SOCIAL.map(s => (
                            <a key={s.label} href={s.href} target="_blank" rel="noopener" aria-label={s.label}>
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={s.d} /></svg>
                            </a>
                        ))}
                    </nav>
                </div>
            </aside>

            <section className={styles.side}>
                <div className={styles.stop}>
                    <span className={styles.stopText}>{prompt}</span>
                    <Link href={link.href}>{link.label}</Link>
                    <ThemeSwitch className={styles.thmD} />
                </div>
                <div className={styles.form}>
                    {children}
                    <p className={styles.newin}>{prompt} <Link href={link.href}>{link.label}</Link></p>
                </div>
                <div className={styles.legal}>
                    <span>© {year} Locomotive</span>
                    {LEGAL.map(l => <a key={l.label} href={l.href}>{l.label}</a>)}
                </div>
            </section>
        </main>
    );
}

/** The white card: eyebrow, big title (wrap a word in <em> for the gold underline), optional line below. */
export function AuthCard({ eyebrow, title, sub, children }: {
    eyebrow: ReactNode;
    title: ReactNode;
    sub?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div className={styles.ticket}>
            <div className={styles.tkBody}>
                <span className={styles.eyeb}><i />{eyebrow}</span>
                <h1 className={styles.title}>{title}<span className={styles.dot}>.</span></h1>
                {sub && <p className={styles.sub}>{sub}</p>}
                {children}
            </div>
        </div>
    );
}

export function AuthAlert({ type = 'error', children }: { type?: 'error' | 'info'; children: ReactNode }) {
    return (
        <div className={`${styles.alert} ${type === 'info' ? styles.info : ''}`} role={type === 'error' ? 'alert' : 'status'}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 8v4.5M12 16h.01" /></svg>
            <span>{children}</span>
        </div>
    );
}

/** A labelled input with an icon; `aside` sits right of the label (e.g. a link), `error` under the input. */
export function AuthField({ id, label, icon, aside, error, hint, children }: {
    id: string;
    label: string;
    icon: ReactNode;
    aside?: ReactNode;
    error?: string;
    hint?: string;
    children: ReactNode;
}) {
    return (
        <div className={styles.f}>
            <div className={styles.lab}><label htmlFor={id}>{label}</label>{aside}</div>
            <div className={styles.in}>{icon}{children}</div>
            {error ? <p className={styles.err} id={`${id}-err`}>{error}</p> : hint ? <p className={styles.hint}>{hint}</p> : null}
        </div>
    );
}

/** Password input with the design's show/hide eye. */
export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
    const [shown, setShown] = useState(false);
    return (
        <>
            <input {...props} type={shown ? 'text' : 'password'} className={styles.withEye} />
            <button type="button" className={styles.eye} onClick={() => setShown(s => !s)} aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown}>
                {shown
                    ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-2.6 3.4M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7c1.9 0 3.5-.6 4.9-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" /></svg>
                    : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>}
            </button>
        </>
    );
}

export function SubmitButton({ loading, loadingLabel, children }: { loading?: boolean; loadingLabel: string; children: ReactNode }) {
    return (
        <button type="submit" className={styles.go} disabled={loading} aria-busy={loading || undefined}>
            {loading ? <><span className={styles.spin} aria-hidden="true" />{loadingLabel}</> : <>{children}<ArrowRight /></>}
        </button>
    );
}

export function GoogleButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
    return (
        <button className={styles.g} type="button" onClick={onClick}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.2 3.5-8.8z" />
                <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z" />
                <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8z" />
                <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.8 3.6-4.9 6.7-4.9z" />
            </svg>
            {children}
        </button>
    );
}

export function OrLine({ children }: { children: ReactNode }) {
    return <div className={styles.or}>{children}</div>;
}

export function Reassurance({ children }: { children: ReactNode }) {
    return (
        <p className={styles.reass}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
            {children}
        </p>
    );
}

export function DoneMark() {
    return <div className={styles.doneMark}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg></div>;
}

/** The design's email check. */
export const looksLikeEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
