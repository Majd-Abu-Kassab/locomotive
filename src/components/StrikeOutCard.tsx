import { Strikethrough } from 'lucide-react';
import type { EliminationStats } from '@/lib/api';

const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '—');
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * How the student uses strike-out (crossing out options during a test),
 * from tests taken since it was added. Overall, then per subject.
 */
export default function StrikeOutCard({ stats }: { stats: EliminationStats }) {
    const o = stats.overall;
    const measures = [
        {
            label: 'Eliminated the correct answer',
            value: pct(o.wrong_struck_key, o.wrong),
            detail: `${o.wrong_struck_key} of ${count(o.wrong, 'wrong answer', 'wrong answers')}`,
            hint: 'Ruled out the right answer, then got it wrong. Lower is better.',
        },
        {
            label: 'Elimination accuracy',
            value: pct(o.struck_wrong, o.struck),
            detail: `${o.struck_wrong} of ${count(o.struck, 'option', 'options')} you struck`,
            hint: 'Struck options that really were wrong. Higher is better.',
        },
        {
            label: 'Narrowed to two, then missed',
            value: pct(o.wrong_from_two, o.wrong),
            detail: `${o.wrong_from_two} of ${count(o.wrong, 'wrong answer', 'wrong answers')}`,
            hint: 'Struck three options, then picked the wrong one of the last two.',
        },
    ];
    return (
        <div className="card" style={{ marginBottom: 'var(--space-6)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                <Strikethrough size={20} style={{ color: 'var(--brand-accent-light)' }} />
                <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>Strike-out</h2>
            </div>
            <p className="text-secondary text-sm" style={{ marginBottom: 'var(--space-5)' }}>
                How you cross out options during tests. Eliminating the correct answer is a different mistake
                from not knowing the topic. Counts tests taken since strike-out was added.
            </p>
            {o.struck === 0 ? (
                <p className="text-secondary text-sm">
                    You haven’t crossed out any options yet. During a test, use the <s>ab</s> button next to an
                    option to rule it out (or right-click it, or press and hold it on a phone or tablet).
                </p>
            ) : (
                <>
                    <div className="grid grid-3" style={{ marginBottom: stats.subjects.length > 0 ? 'var(--space-5)' : 0 }}>
                        {measures.map(m => (
                            <div key={m.label} className="stat-card" title={m.hint}>
                                <div className="stat-value">{m.value}</div>
                                <div className="stat-label">{m.label}</div>
                                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-tertiary)', marginTop: 'var(--space-1)' }}>{m.detail}</div>
                                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: 'var(--space-2)' }}>{m.hint}</div>
                            </div>
                        ))}
                    </div>
                    {stats.subjects.length > 0 && (
                        <div className="table-wrapper">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Subject</th>
                                        <th>Eliminated the correct answer</th>
                                        <th>Elimination accuracy</th>
                                        <th>Narrowed to two, then missed</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {stats.subjects.map(s => (
                                        <tr key={s.subject}>
                                            <td style={{ fontWeight: 500 }}>{s.subject}</td>
                                            <td>{pct(s.wrong_struck_key, s.wrong)} <span className="text-secondary text-sm">({s.wrong_struck_key}/{s.wrong})</span></td>
                                            <td>{pct(s.struck_wrong, s.struck)} <span className="text-secondary text-sm">({s.struck_wrong}/{s.struck})</span></td>
                                            <td>{pct(s.wrong_from_two, s.wrong)} <span className="text-secondary text-sm">({s.wrong_from_two}/{s.wrong})</span></td>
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
