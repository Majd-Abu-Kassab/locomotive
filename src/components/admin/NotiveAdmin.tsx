'use client';

import { useEffect, useState } from 'react';
import { Loader2, NotebookPen, FileText, Folder, Users, Lock, TrendingUp, Trash2, RotateCcw, Search } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import type { AdminRole } from '@/lib/api';
import { AdminBinEntry, NotiveUsage, adminGetNotiveUsage, adminGetStudentBin, adminRestoreBatch, asNotiveError } from '@/lib/notive/api';
import { formatDate, formatDateTime } from '@/lib/notive/format';

// Notive for staff: counts and dates only. No one here can read a note.

interface Props {
    role: AdminRole;
    toast: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}

function Stat({ label, value, icon, color, hint }: { label: string; value: React.ReactNode; icon: React.ReactNode; color: string; hint?: string }) {
    return (
        <div className="stat-card" title={hint}>
            <div className="stat-icon" style={{ background: `${color}22`, color }}>{icon}</div>
            <div className="stat-value">{value}</div>
            <div className="stat-label">{label}</div>
        </div>
    );
}

function Usage() {
    const supabase = useSupabase();
    const [u, setU] = useState<NotiveUsage | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        adminGetNotiveUsage(supabase).then(setU).catch(e => setError(asNotiveError(e).message));
    }, [supabase]);

    if (error) return <p className="text-secondary">{error}</p>;
    if (!u) return <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-8)' }}><Loader2 size={28} style={{ animation: 'spin 1s linear infinite' }} /></div>;

    const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');
    const recent = [...(u.per_day || [])].reverse().slice(0, 14);

    return (
        <>
            <div className="grid grid-4" style={{ marginBottom: 'var(--space-6)', gap: 'var(--space-4)' }}>
                <Stat label="Notebooks opened" value={u.notebooks} icon={<NotebookPen size={18} />} color="#A99DFF" hint="Students (and staff) who have opened Notive at least once" />
                <Stat label="Opened in the last 7 days" value={`${u.opened_7d} (${pct(u.opened_7d, u.active_students_7d)})`} icon={<Users size={18} />} color="#34d399" hint="Students who opened Notive this week, and their share of students active on the site this week" />
                <Stat label="Pages (live)" value={u.pages_live.toLocaleString()} icon={<FileText size={18} />} color="#f59e0b" hint={`${u.pages_in_bin} more in bins`} />
                <Stat label="Avg pages per notebook" value={u.avg_pages_per_notebook ?? '—'} icon={<FileText size={18} />} color="#fb7185" hint={`${u.notebooks_with_pages} notebooks have pages`} />
                <Stat label="Pages made (7 / 30 days)" value={`${u.pages_created_7d} / ${u.pages_created_30d}`} icon={<TrendingUp size={18} />} color="#a78bfa" />
                <Stat label="Own folders made (30 days)" value={u.folders_created_30d} icon={<Folder size={18} />} color="#60a5fa" hint={`${u.folders_live} folders in total, starter ones included`} />
                <Stat label="Paid Notive accounts" value={u.paid_accounts} icon={<TrendingUp size={18} />} color="#34d399" />
                <Stat label="Read-only (paid ended)" value={u.read_only_accounts} icon={<Lock size={18} />} color="#f59e0b" />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 'var(--space-6)', marginBottom: 'var(--space-6)' }}>
                <div className="card">
                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)' }}>Free limits</h3>
                    <table style={{ width: '100%' }}>
                        <tbody>
                            <tr><td className="text-secondary">Hit the 300-character limit (30 days)</td><td style={{ textAlign: 'right', fontWeight: 600 }}>{u.char_limit_30d}</td></tr>
                            <tr><td className="text-secondary">Hit the 30-page limit (30 days)</td><td style={{ textAlign: 'right', fontWeight: 600 }}>{u.page_limit_30d}</td></tr>
                            <tr><td className="text-secondary">Free accounts at 30 pages now</td><td style={{ textAlign: 'right', fontWeight: 600 }}>{u.free_at_page_cap}</td></tr>
                            <tr><td className="text-secondary">Hit a limit (60 days), then got Notive within 14 days</td><td style={{ textAlign: 'right', fontWeight: 600 }}>{u.upgraded_within_14d} of {u.limit_hit_60d} ({pct(u.upgraded_within_14d, u.limit_hit_60d)})</td></tr>
                        </tbody>
                    </table>
                </div>
                <div className="card">
                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)' }}>Last 14 days</h3>
                    <table style={{ width: '100%' }}>
                        <thead><tr><th style={{ textAlign: 'left' }}>Day</th><th style={{ textAlign: 'right' }}>Opened</th><th style={{ textAlign: 'right' }}>Pages made</th><th style={{ textAlign: 'right' }}>Own folders</th></tr></thead>
                        <tbody>
                            {recent.map(d => (
                                <tr key={d.day}>
                                    <td className="text-secondary" style={{ whiteSpace: 'nowrap' }}>{formatDate(d.day)}</td>
                                    <td style={{ textAlign: 'right' }}>{d.opened}</td>
                                    <td style={{ textAlign: 'right' }}>{d.pages}</td>
                                    <td style={{ textAlign: 'right' }}>{d.folders}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
            <p className="text-secondary text-xs" style={{ marginBottom: 'var(--space-6)' }}>
                Counts only. Note titles and text are never shown here. Pages from lessons and questions arrive in a later release
                ({Object.entries(u.pages_by_origin || {}).map(([k, n]) => `${k}: ${n}`).join(', ') || 'none yet'}).
            </p>
        </>
    );
}

function RestoreTool({ toast }: { toast: Props['toast'] }) {
    const supabase = useSupabase();
    const [email, setEmail] = useState('');
    const [rows, setRows] = useState<AdminBinEntry[] | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState('');
    const [confirm, setConfirm] = useState<AdminBinEntry | null>(null);

    const find = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!email.trim()) return;
        setBusy('find');
        setError('');
        setRows(null);
        try {
            setRows(await adminGetStudentBin(supabase, email.trim()));
        } catch (err) {
            setError(asNotiveError(err).message);
        } finally {
            setBusy(null);
        }
    };

    const restore = async (r: AdminBinEntry) => {
        setBusy(r.batch);
        try {
            const res = await adminRestoreBatch(supabase, r.user_id, r.batch);
            toast(`Restored ${res.pages} page${res.pages === 1 ? '' : 's'}${res.folders ? ` and ${res.folders} folder${res.folders === 1 ? '' : 's'}` : ''}.`, 'success');
            setRows(list => list?.filter(x => x.batch !== r.batch) ?? null);
        } catch (err) {
            toast(asNotiveError(err).message, 'error');
        } finally {
            setBusy(null);
            setConfirm(null);
        }
    };

    return (
        <div className="card">
            <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-2)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Trash2 size={18} /> Restore a student’s deleted pages
            </h3>
            <p className="text-secondary text-sm" style={{ marginBottom: 'var(--space-4)' }}>
                For when a student deleted notes by mistake. You see only when things were deleted and how many pages; never names or text.
                Deleted items are kept for 30 days.
            </p>
            <form onSubmit={find} style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginBottom: 'var(--space-4)' }}>
                <input className="input" style={{ flex: '1 1 260px' }} type="email" placeholder="Student’s email" value={email} onChange={e => setEmail(e.target.value)} />
                <button type="submit" className="btn btn-primary" disabled={!email.trim() || busy === 'find'}>
                    {busy === 'find' ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Search size={14} />} Look up
                </button>
            </form>
            {error && <p style={{ color: 'var(--color-danger)' }} className="text-sm">{error}</p>}
            {rows && rows.length === 0 && <p className="text-secondary text-sm">Nothing in this student’s bin.</p>}
            {rows && rows.length > 0 && (
                <div className="table-wrapper">
                    <table>
                        <thead><tr><th>Deleted</th><th>What</th><th>Pages</th><th>Gone for good on</th><th /></tr></thead>
                        <tbody>
                            {rows.map(r => (
                                <tr key={r.batch}>
                                    <td>{formatDateTime(r.deleted_at)}</td>
                                    <td className="text-secondary">{r.kind === 'folder' ? `Folder${r.folders > 1 ? ` (+${r.folders - 1} inside)` : ''}` : 'Page'}</td>
                                    <td>{r.pages}</td>
                                    <td className="text-secondary">{formatDate(r.purge_on)}</td>
                                    <td style={{ textAlign: 'right' }}>
                                        <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => setConfirm(r)}>
                                            {busy === r.batch ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <RotateCcw size={14} />} Restore
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {confirm && (
                <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) setConfirm(null); }}>
                    <div className="modal">
                        <h3 style={{ marginBottom: 'var(--space-3)' }}>Restore these pages?</h3>
                        <p className="text-secondary" style={{ marginBottom: 'var(--space-5)' }}>
                            {confirm.pages} page{confirm.pages === 1 ? '' : 's'} deleted {formatDateTime(confirm.deleted_at)} go back into {email.trim()}’s notebook.
                        </p>
                        <div style={{ display: 'flex', gap: 'var(--space-2)', justifyContent: 'flex-end' }}>
                            <button type="button" className="btn btn-ghost" onClick={() => setConfirm(null)}>Cancel</button>
                            <button type="button" className="btn btn-primary" onClick={() => restore(confirm)} disabled={!!busy}>Restore</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function NotiveAdmin({ role, toast }: Props) {
    const seesUsage = role === 'super_admin' || role === 'analyst';
    const restores = role === 'super_admin' || role === 'support';
    return (
        <div>
            {seesUsage && <Usage />}
            {restores && <RestoreTool toast={toast} />}
        </div>
    );
}
