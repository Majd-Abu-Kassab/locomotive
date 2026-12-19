'use client';

import { useEffect, useState } from 'react';
import { Loader2, Eye, Check, Undo2 } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import { useToast } from '@/components/Toast';
import { RichTextPreview } from '@/components/RichTextEditor';
import {
    getMistake, setMistakeReason, setMistakeUnderstood,
    MISTAKE_REASONS, MistakeEntry as Entry, MistakeItem, MistakeReason, MistakeTab,
} from '@/lib/api';
import QuestionFlashcard from '@/components/memotive/QuestionFlashcard';
import QuestionNotive from '@/components/notive/QuestionNotive';
import { shortDate } from './dates';

const LETTERS = 'ABCDEFGHIJ';

/**
 * One mistake, opened. Loaded from the server when opened. The student's own
 * answer and struck options show straight away; the correct answer and the
 * explanation stay covered until "Show answer". Nothing can be answered.
 */
export default function MistakeEntry({ questionId, onChange, onMoved }: {
    questionId: string;
    /** The reason changed: update the row in the list. */
    onChange: (patch: Partial<MistakeItem>) => void;
    /** Marked as understood, or moved back: the row leaves this tab. */
    onMoved: (to: MistakeTab) => void;
}) {
    const supabase = useSupabase();
    const { addToast } = useToast();
    const [entry, setEntry] = useState<Entry | null>(null);
    const [state, setState] = useState<'loading' | 'ready' | 'gone' | 'error'>('loading');
    const [revealed, setRevealed] = useState(false);
    const [moving, setMoving] = useState(false);

    useEffect(() => {
        let cancelled = false;
        getMistake(supabase, questionId)
            .then(e => {
                if (cancelled) return;
                setEntry(e);
                setState(e ? 'ready' : 'gone');
            })
            .catch(() => { if (!cancelled) setState('error'); });
        return () => { cancelled = true; };
    }, [supabase, questionId]);

    if (state === 'loading') {
        return (
            <div className="mk-entry mk-entry-loading">
                <Loader2 size={20} className="mk-spin" /> Loading the question…
            </div>
        );
    }
    if (state !== 'ready' || !entry) {
        return (
            <div className="mk-entry mk-entry-loading">
                {state === 'gone'
                    ? 'This question can’t be opened any more.'
                    : 'The question couldn’t be loaded. Check your connection and try again.'}
            </div>
        );
    }

    const q = entry.question;
    const wrong = entry.kind === 'wrong';

    const pickReason = async (reason: MistakeReason) => {
        const before = entry.reason;
        const next = before === reason ? null : reason; // tapping the chosen one clears it
        setEntry({ ...entry, reason: next });
        onChange({ reason: next });
        try {
            await setMistakeReason(supabase, questionId, next);
        } catch {
            setEntry(e => e && { ...e, reason: before });
            onChange({ reason: before });
            addToast('Couldn’t save the reason. Please try again.', 'error');
        }
    };

    const move = async (understood: boolean) => {
        setMoving(true);
        try {
            await setMistakeUnderstood(supabase, questionId, understood);
            const to: MistakeTab = understood ? 'understood' : wrong ? 'to_review' : 'skipped';
            addToast(understood ? 'Moved to Understood.' : `Moved back to ${wrong ? 'To review' : 'Skipped'}.`, 'success');
            onMoved(to);
        } catch {
            addToast('Couldn’t move it. Please try again.', 'error');
            setMoving(false);
        }
    };

    return (
        <div className="mk-entry" id={`mk-entry-${questionId}`}>
            <div className="mk-entry-head">
                <span className="mk-pill">{entry.subject}{entry.topic ? ` · ${entry.topic}` : ''}</span>
                <span className="mk-entry-when">
                    {wrong
                        ? `Wrong ${entry.times_wrong === 1 ? 'once' : `${entry.times_wrong} times`}`
                        : 'Left unanswered'}
                    {' · '}last in {entry.test_name}, {shortDate(entry.at)}
                </span>
            </div>

            {entry.updated && (
                <p className="mk-note">This question was updated after you answered it. This is the current version.</p>
            )}
            {entry.later_correct && (
                <p className="mk-note ok"><Check size={14} /> Later answered correctly</p>
            )}

            <div className="mk-stem">
                <RichTextPreview text={q.stem} />
                {q.image_url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="mk-stem-image" src={q.image_url} alt="Question diagram" />
                )}
            </div>

            <ul className="mk-options" aria-label="Options">
                {q.options.map((opt, i) => {
                    const struck = entry.eliminated?.includes(i) ?? false;
                    const mine = entry.picked === i;
                    const key = revealed && q.correct_answer === i;
                    const cls = ['mk-option', struck && 'struck', mine && 'mine', key && 'correct', revealed && mine && !key && 'incorrect']
                        .filter(Boolean).join(' ');
                    return (
                        <li key={i} className={cls}>
                            <span className="mk-option-letter" aria-hidden="true">{LETTERS[i]}</span>
                            <span className="mk-sr-only">Option {LETTERS[i]}: </span>
                            <span className="mk-option-text">
                                <RichTextPreview text={opt} />
                                {struck && <span className="mk-sr-only"> (you eliminated this)</span>}
                            </span>
                            {(mine || key) && (
                                <span className="mk-option-tags">
                                    {mine && <span className="mk-tag pick">Your answer</span>}
                                    {key && <span className="mk-tag ok">Correct</span>}
                                </span>
                            )}
                        </li>
                    );
                })}
            </ul>

            {!revealed ? (
                <button type="button" className="mk-reveal" onClick={() => setRevealed(true)}>
                    <Eye size={16} /> Show answer
                </button>
            ) : (
                <div className="mk-answer">
                    {entry.eliminated_correct && (
                        <div className="mk-struck-note"><strong>You eliminated the correct answer.</strong></div>
                    )}
                    {q.explanation && (
                        <div className="mk-explanation">
                            <strong>Explanation. </strong>
                            <RichTextPreview text={q.explanation} />
                        </div>
                    )}
                    <div className="qf-row">
                        <QuestionFlashcard questionId={questionId} />
                        <QuestionNotive questionId={questionId} />
                    </div>

                    {wrong && (
                        <div className="mk-reasons">
                            <div className="mk-reasons-label" id={`mk-why-${questionId}`}>Why did I get this wrong?</div>
                            <div className="mk-reason-list" role="group" aria-labelledby={`mk-why-${questionId}`}>
                                {MISTAKE_REASONS.map(r => (
                                    <button
                                        key={r.key}
                                        type="button"
                                        className={`mk-reason ${entry.reason === r.key ? 'active' : ''}`}
                                        aria-pressed={entry.reason === r.key}
                                        onClick={() => pickReason(r.key)}
                                    >
                                        {r.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="mk-actions">
                        {entry.understood ? (
                            <button type="button" className="btn btn-secondary" disabled={moving} onClick={() => move(false)}>
                                <Undo2 size={16} /> Move back to {wrong ? 'To review' : 'Skipped'}
                            </button>
                        ) : (
                            <button type="button" className="btn btn-primary" disabled={moving} onClick={() => move(true)}>
                                <Check size={16} /> Mark as understood
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
