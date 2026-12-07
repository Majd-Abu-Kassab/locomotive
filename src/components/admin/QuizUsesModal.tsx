'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ListChecks, Loader2, RotateCcw, X } from 'lucide-react';
import { adminGetQuizUses, adminResetQuizUses, type PlatformUser, type QuizUse } from '@/lib/api';
import StudentCell from './StudentCell';

const dateLabel = (iso: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

/**
 * A student's course quiz uses (each question can be used in 4 quizzes,
 * supabase/quiz-setup.sql), and giving a quiz's uses back, e.g. after a
 * technical problem. Super admins only, like the Users tab.
 */
export default function QuizUsesModal({ supabase, user, name, toast, onClose }: {
    supabase: SupabaseClient;
    user: PlatformUser;
    name: string;
    toast: (message: string, type: 'success' | 'error') => void;
    onClose: () => void;
}) {
    const [rows, setRows] = useState<QuizUse[] | null>(null);
    const [error, setError] = useState('');
    const [reloads, setReloads] = useState(0);
    // The quiz being given back.
    const [busy, setBusy] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        adminGetQuizUses(supabase, user.id).then(
            list => { if (!cancelled) { setRows(list); setError(''); } },
            err => { if (!cancelled) setError(err instanceof Error ? err.message : 'Couldn’t load their quiz uses.'); },
        );
        return () => { cancelled = true; };
    }, [supabase, user.id, reloads]);

    const giveBack = async (row: QuizUse) => {
        if (!confirm(`Give ${user.email ?? 'this student'} every use of “${row.quiz}” back? All ${row.questions} of its questions go back into their quizzes, and the review list for this quiz empties.`)) return;
        setBusy(row.lesson_id);
        try {
            await adminResetQuizUses(supabase, user.id, row.lesson_id);
            toast(`Gave back the uses of “${row.quiz}”.`, 'success');
            setReloads(n => n + 1);
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Couldn’t give the uses back.', 'error');
        }
        setBusy(null);
    };

    // In <body>: the card's blur would otherwise trap the window inside the card.
    return createPortal(
        <div className="modal-overlay" onClick={() => { if (!busy) onClose(); }}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 720 }} role="dialog" aria-label="Quiz uses">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)' }}>
                    <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                        <ListChecks size={20} /> Quiz uses
                    </h2>
                    <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={!!busy} aria-label="Close"><X size={16} /></button>
                </div>
                <div style={{ padding: 'var(--space-3)', background: 'var(--bg-glass)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-sm)', marginBottom: 'var(--space-3)' }}>
                    <StudentCell name={name} email={user.email} userId={user.id} />
                </div>
                <p className="text-sm text-secondary" style={{ marginBottom: 'var(--space-4)' }}>
                    Each question can be used in 4 quizzes; after that it’s in the student’s review list instead.
                    <strong> Give back</strong> resets every question of that quiz to 0 uses.
                </p>

                {error ? (
                    <p className="text-sm" style={{ color: 'var(--color-danger)' }}>{error}</p>
                ) : rows === null ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', color: 'var(--text-secondary)' }}>
                        <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> Loading…
                    </div>
                ) : rows.length === 0 ? (
                    <p className="text-sm text-secondary">They haven’t submitted any course quizzes yet.</p>
                ) : (
                    <div className="table-wrapper">
                        <table>
                            <thead><tr><th>Quiz</th><th>Used up</th><th>Used at least once</th><th>Last quiz</th><th></th></tr></thead>
                            <tbody>
                                {rows.map(r => (
                                    <tr key={r.lesson_id}>
                                        <td>
                                            <div className="text-sm" style={{ fontWeight: 600 }}>{r.quiz}</div>
                                            <div className="text-xs text-secondary">{r.course}</div>
                                        </td>
                                        <td className="text-sm" style={{ color: r.used_up ? 'var(--color-warning)' : undefined }}>{r.used_up} of {r.questions}</td>
                                        <td className="text-sm">{r.used} of {r.questions}</td>
                                        <td className="text-xs text-secondary">{dateLabel(r.last_used_at)}</td>
                                        <td style={{ textAlign: 'right' }}>
                                            <button className="btn btn-ghost btn-sm" onClick={() => giveBack(r)} disabled={!!busy}>
                                                {busy === r.lesson_id
                                                    ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                                                    : <RotateCcw size={14} />} Give back
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>,
        document.body,
    );
}
