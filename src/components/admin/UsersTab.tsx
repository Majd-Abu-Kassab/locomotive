'use client';

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, ListChecks, Loader2, RefreshCw, Search, Trash2, UsersRound, X } from 'lucide-react';
import { ADMIN_ROLE_LABELS, adminDeleteUser, adminListUsers, type PlatformUser } from '@/lib/api';
import StudentCell from './StudentCell';
import QuizUsesModal from './QuizUsesModal';

const PROVIDER_LABEL: Record<string, string> = { google: 'Google', email: 'Email' };

const dateLabel = (iso: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};
const fullName = (u: PlatformUser) => [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const euros = (n: number) => `€${n % 1 ? n.toFixed(2) : n.toFixed(0)}`;

/**
 * Every account on the platform (super admins only), and deleting one for
 * good: the account and everything about it, as if it never existed.
 */
export default function UsersTab({ supabase, currentUserId, toast, onDeleted }: {
    supabase: SupabaseClient;
    currentUserId: string;
    toast: (message: string, type: 'success' | 'error') => void;
    /** After a delete, so the other tabs can drop the person's rows. */
    onDeleted: (user: PlatformUser) => void;
}) {
    const [users, setUsers] = useState<PlatformUser[] | null>(null);
    const [loadError, setLoadError] = useState('');
    const [reloads, setReloads] = useState(0);
    const [query, setQuery] = useState('');
    const [deleting, setDeleting] = useState<PlatformUser | null>(null);
    const [typed, setTyped] = useState('');
    const [busy, setBusy] = useState(false);
    // Whose quiz uses are open (to give some back).
    const [usesOf, setUsesOf] = useState<PlatformUser | null>(null);

    useEffect(() => {
        let cancelled = false;
        adminListUsers(supabase).then(list => {
            if (cancelled) return;
            setUsers(list);
            setLoadError('');
        }, err => {
            if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Couldn’t load the accounts.');
        });
        return () => { cancelled = true; };
    }, [supabase, reloads]);

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return users ?? [];
        return (users ?? []).filter(u => [fullName(u), u.email ?? ''].some(text => text.toLowerCase().includes(q)));
    }, [users, query]);

    // They type the email to confirm (or DELETE, for an account without one).
    const confirmWord = deleting?.email ?? 'DELETE';
    const confirmed = typed.trim().toLowerCase() === confirmWord.toLowerCase();

    const openDelete = (u: PlatformUser) => { setDeleting(u); setTyped(''); };
    const closeDelete = () => { if (!busy) setDeleting(null); };

    const runDelete = async () => {
        if (!deleting || !confirmed) return;
        setBusy(true);
        try {
            await adminDeleteUser(supabase, deleting.id);
            toast(`Deleted ${deleting.email ?? 'the account'} and all of their data.`, 'success');
            setUsers(prev => prev?.filter(u => u.id !== deleting.id) ?? prev);
            onDeleted(deleting);
            setDeleting(null);
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Couldn’t delete the account.', 'error');
        }
        setBusy(false);
    };

    return (
        <div className="card">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <UsersRound size={18} /> All users
                </h3>
                <button className="btn btn-ghost btn-sm" onClick={() => setReloads(n => n + 1)} aria-label="Reload the list">
                    <RefreshCw size={14} /> Reload
                </button>
            </div>
            <p className="text-secondary text-sm" style={{ marginBottom: 'var(--space-4)' }}>
                Every account on the platform, newest first. <strong>Delete</strong> removes an account and everything about it for good.
                Admins can’t be deleted here: remove their role in <strong>Team</strong> first.
                <strong> Quiz uses</strong> shows which quiz questions a student has used up, and gives a quiz’s uses back.
            </p>

            <div style={{ position: 'relative', marginBottom: 'var(--space-3)' }}>
                <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
                <input
                    className="input"
                    placeholder="Search by name or email…"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    style={{ paddingLeft: 30, width: '100%' }}
                    aria-label="Search users"
                />
            </div>

            {loadError ? (
                <p className="text-sm" style={{ color: 'var(--color-danger)' }}>{loadError}</p>
            ) : users === null ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', color: 'var(--text-secondary)' }}>
                    <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> Loading accounts…
                </div>
            ) : (
                <>
                    <p className="text-xs text-secondary" style={{ marginBottom: 'var(--space-3)' }}>
                        {query.trim() ? `${shown.length} of ${plural(users.length, 'account')}` : plural(users.length, 'account')}
                    </p>
                    <div className="table-wrapper">
                        <table>
                            <thead><tr><th>User</th><th>Joined</th><th>Last active</th><th>Signs in with</th><th>Access</th><th>Paid</th><th>Tests</th><th></th></tr></thead>
                            <tbody>
                                {shown.length === 0 ? (
                                    <tr><td colSpan={8} className="text-sm text-secondary" style={{ textAlign: 'center', padding: 'var(--space-6)' }}>No accounts match.</td></tr>
                                ) : shown.map(u => (
                                    <tr key={u.id}>
                                        <td style={{ maxWidth: 240 }}><StudentCell name={fullName(u)} email={u.email} userId={u.id} /></td>
                                        <td className="text-xs text-secondary">{dateLabel(u.created_at)}</td>
                                        <td className="text-xs text-secondary">{dateLabel(u.last_active)}</td>
                                        <td className="text-xs text-secondary">{u.providers.map(p => PROVIDER_LABEL[p] ?? p).join(', ') || '—'}</td>
                                        <td className="text-sm">{u.access_count || '—'}</td>
                                        <td className="text-sm">{u.paid_count ? euros(u.paid_total) : '—'}</td>
                                        <td className="text-sm">{u.test_count || '—'}</td>
                                        <td style={{ textAlign: 'right' }}>
                                            {u.id === currentUserId ? (
                                                <span className="badge" style={{ fontSize: 10 }}>You</span>
                                            ) : u.admin_role ? (
                                                <span className="badge badge-accent" style={{ fontSize: 10 }} title="Remove their role in Team to delete this account">
                                                    {ADMIN_ROLE_LABELS[u.admin_role] ?? 'Admin'}
                                                </span>
                                            ) : (
                                                <span style={{ display: 'inline-flex', gap: 4 }}>
                                                    <button className="btn btn-ghost btn-sm" onClick={() => setUsesOf(u)} title="See their quiz uses and give some back">
                                                        <ListChecks size={14} /> Quiz uses
                                                    </button>
                                                    <button className="btn btn-ghost btn-sm" style={{ color: 'var(--color-danger)' }} onClick={() => openDelete(u)}>
                                                        <Trash2 size={14} /> Delete
                                                    </button>
                                                </span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}

            {usesOf && (
                <QuizUsesModal supabase={supabase} user={usesOf} name={fullName(usesOf)} toast={toast} onClose={() => setUsesOf(null)} />
            )}

            {/* In <body>: the card's blur would otherwise pin the window to the
                middle of the (long) card instead of the screen. */}
            {deleting && createPortal(
                <div className="modal-overlay" onClick={closeDelete}>
                    <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }} role="dialog" aria-label="Delete this account for good">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)' }}>
                            <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                <AlertTriangle size={20} style={{ color: 'var(--color-danger)' }} /> Delete this account for good?
                            </h2>
                            <button className="btn btn-ghost btn-sm" onClick={closeDelete} disabled={busy} aria-label="Close"><X size={16} /></button>
                        </div>
                        <div style={{ padding: 'var(--space-3)', background: 'var(--bg-glass)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-sm)', marginBottom: 'var(--space-4)' }}>
                            <StudentCell name={fullName(deleting)} email={deleting.email} userId={deleting.id} />
                        </div>
                        <p className="text-sm" style={{ marginBottom: 'var(--space-2)' }}>This deletes everything about them, as if they never existed:</p>
                        <ul className="text-sm text-secondary" style={{ margin: '0 0 var(--space-4)', paddingLeft: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <li>Their account and sign-in{deleting.providers.length ? ` (${deleting.providers.map(p => PROVIDER_LABEL[p] ?? p).join(', ')})` : ''}. They’re signed out everywhere.</li>
                            <li>{deleting.access_count ? `Their access to ${plural(deleting.access_count, 'course block')}` : 'Any course access'}, including revoked access.</li>
                            {deleting.paid_count > 0 && (
                                <li style={{ color: 'var(--color-warning)' }}>
                                    {plural(deleting.paid_count, 'payment')} ({euros(deleting.paid_total)}): {deleting.paid_count === 1 ? 'it disappears' : 'they disappear'} from Finance and Total Revenue. PayPal keeps its own record.
                                </li>
                            )}
                            <li>{deleting.test_count ? `${plural(deleting.test_count, 'test')} and their answers` : 'Any tests'}, Memotive subjects and cards, lesson progress, study time, schedule, notifications and support messages.</li>
                        </ul>
                        <p className="text-sm" style={{ marginBottom: 'var(--space-4)' }}>
                            <strong>This can’t be undone.</strong> They can sign up again later, as a new student with nothing from before.
                        </p>
                        <div className="input-group" style={{ marginBottom: 'var(--space-4)' }}>
                            <label htmlFor="delete-confirm">Type {deleting.email ? 'their email' : 'DELETE'} to confirm</label>
                            <input
                                id="delete-confirm"
                                className="input"
                                value={typed}
                                onChange={e => setTyped(e.target.value)}
                                placeholder={deleting.email ? 'The email shown above' : 'DELETE'}
                                autoComplete="off"
                                onKeyDown={e => { if (e.key === 'Enter') runDelete(); }}
                            />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
                            <button className="btn btn-ghost btn-sm" onClick={closeDelete} disabled={busy}>Cancel</button>
                            <button
                                className="btn btn-danger btn-sm"
                                onClick={runDelete}
                                disabled={!confirmed || busy}
                                style={!confirmed || busy ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
                            >
                                {busy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Trash2 size={14} />} Delete forever
                            </button>
                        </div>
                    </div>
                </div>,
                document.body,
            )}
        </div>
    );
}
