import Link from 'next/link';
import { TrendingDown } from 'lucide-react';
import { MISTAKE_REASONS, MistakeReasonCounts, MistakeReasonStats } from '@/lib/api';
import './LosePointsCard.css';

const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * "Why I lose points": the reasons students pick in My Mistakes, as shares of
 * the wrong answers that have a reason (the number counted is shown), plus
 * how many of those had the correct option struck out. Overall, then per subject.
 */
export default function LosePointsCard({ stats }: { stats: MistakeReasonStats }) {
    const o = stats.overall;
    // Largest first; equal shares keep the picker's order.
    const rows = MISTAKE_REASONS
        .map((r, i) => ({ ...r, n: o[r.key as keyof MistakeReasonCounts] as number, i }))
        .sort((a, b) => b.n - a.n || a.i - b.i);

    return (
        <div className="card" style={{ marginBottom: 'var(--space-6)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                <TrendingDown size={20} style={{ color: 'var(--brand-accent-light)' }} />
                <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>Why I lose points</h2>
            </div>

            {o.counted === 0 ? (
                <p className="text-secondary text-sm">
                    You have {plural(o.wrong, 'wrong answer', 'wrong answers')} in{' '}
                    <Link href="/mistakes" className="lp-link">My Mistakes</Link>. Open one, press Show answer and pick why
                    you got it wrong: this breakdown shows where your points go.
                </p>
            ) : (
                <>
                    <p className="text-secondary text-sm" style={{ marginBottom: 'var(--space-5)' }}>
                        Reasons you picked in <Link href="/mistakes" className="lp-link">My Mistakes</Link>.
                        Based on {o.counted} of your {plural(o.wrong, 'wrong answer', 'wrong answers')}: only the ones with a reason are counted.
                    </p>

                    <ul className="lp-bars" aria-label={`Reasons, as a share of ${o.counted} wrong answers`}>
                        {rows.map(r => {
                            const share = pct(r.n, o.counted);
                            return (
                                <li key={r.key} className="lp-row" title={`${r.label}: ${r.n} of ${o.counted}`}>
                                    <span className="lp-name">{r.label}</span>
                                    <span className="lp-track" aria-hidden="true">
                                        {r.n > 0 && <span className="lp-fill" style={{ width: `${Math.max(share, 1)}%` }} />}
                                    </span>
                                    <span className="lp-value">
                                        {share}% <span className="lp-of">({r.n})</span>
                                    </span>
                                </li>
                            );
                        })}
                    </ul>

                    <p className="lp-struck">
                        <strong>{pct(o.eliminated_correct, o.counted)}%</strong> of them had the correct answer struck out
                        ({o.eliminated_correct} of {o.counted}).
                    </p>

                    {stats.subjects.length > 1 && (
                        <div className="table-wrapper" style={{ marginTop: 'var(--space-5)' }}>
                            <table>
                                <thead>
                                    <tr>
                                        <th>Subject</th>
                                        {MISTAKE_REASONS.map(r => <th key={r.key}>{r.label}</th>)}
                                        <th>Correct answer struck out</th>
                                        <th>Counted</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {stats.subjects.map(s => (
                                        <tr key={s.subject}>
                                            <td style={{ fontWeight: 500 }}>{s.subject}</td>
                                            {MISTAKE_REASONS.map(r => {
                                                const n = s[r.key as keyof MistakeReasonCounts] as number;
                                                return <td key={r.key}>{s.counted ? `${pct(n, s.counted)}%` : '—'}</td>;
                                            })}
                                            <td>{s.counted ? `${pct(s.eliminated_correct, s.counted)}%` : '—'}</td>
                                            <td className="text-secondary">{s.counted} of {s.wrong}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
