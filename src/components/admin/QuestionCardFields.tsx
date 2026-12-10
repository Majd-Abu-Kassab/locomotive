'use client';

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { Wand2, Link2 } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import { RichTextToolbar, RichTextPreview } from '@/components/RichTextEditor';
import './prepared-cards.css';
import { adminGetQuestionCards, adminSetQuestionCard, summaryToLearn, CARD_MAX, QuestionCard } from '@/lib/preparedCards';

export interface QuestionCardFieldsHandle {
    /** Save the card for the (saved) question. Returns an error message, or null. */
    save: (questionId: string) => Promise<string | null>;
}

/**
 * "Flashcard front" and "Flashcard back" in the question editor: the card a
 * student adds to Memotive with one click when reviewing this question.
 * Optional. A question can instead use another question's card, for
 * questions that test the same point.
 */
export default function QuestionCardFields({ questionId: idProp, explanation, ref }: {
    /** The question's id; '' for a new question. Only its value when the editor opened is used. */
    questionId: string;
    explanation: string;
    ref?: Ref<QuestionCardFieldsHandle>;
}) {
    const supabase = useSupabase();
    // The id field can be edited; the card loaded is the one of the question that was opened.
    const [questionId] = useState(idProp);
    const [all, setAll] = useState<QuestionCard[] | null>(null);
    const [loadError, setLoadError] = useState(false);
    const [front, setFront] = useState('');
    const [back, setBack] = useState('');
    const [sameAs, setSameAs] = useState('');
    const [separate, setSeparate] = useState(false);
    const frontRef = useRef<HTMLTextAreaElement>(null);
    const backRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        let cancelled = false;
        adminGetQuestionCards(supabase)
            .then(cards => {
                if (cancelled) return;
                setAll(cards);
                const mine = cards.find(c => c.question_id === questionId);
                setFront(mine?.front ?? '');
                setBack(mine?.back ?? '');
            })
            .catch(err => {
                console.error('Prepared cards:', err);
                if (!cancelled) setLoadError(true);
            });
        return () => { cancelled = true; };
    }, [supabase, questionId]);

    const mine = all?.find(c => c.question_id === questionId) ?? null;
    const sharedWith = useMemo(
        () => mine ? (all ?? []).filter(c => c.card_id === mine.card_id && c.question_id !== questionId).map(c => c.question_id) : [],
        [all, mine, questionId],
    );
    const other = sameAs.trim() ? all?.find(c => c.question_id === sameAs.trim()) ?? null : null;
    const draft = useMemo(() => summaryToLearn(explanation), [explanation]);

    useImperativeHandle(ref, () => ({
        save: async (savedId: string) => {
            if (!all) return null; // never loaded: leave the card as it is
            const same = sameAs.trim();
            const changed = same
                ? same !== savedId && other?.card_id !== mine?.card_id
                : front.trim() !== (mine?.front ?? '') || back.trim() !== (mine?.back ?? '') || (separate && sharedWith.length > 0)
                    || savedId !== questionId; // new question, or its id changed
            if (!changed || (!same && !mine && !front.trim() && !back.trim())) return null;
            try {
                await adminSetQuestionCard(supabase, savedId, { front, back, sameAs: same || null, separate });
                return null;
            } catch (err) {
                return err instanceof Error ? err.message : 'Couldn’t save the flashcard.';
            }
        },
    }), [all, sameAs, other, mine, front, back, separate, sharedWith.length, questionId, supabase]);

    if (loadError) {
        return (
            <div className="input-group">
                <label>Flashcard</label>
                <p className="qcf-hint">Couldn’t load the flashcard. Has <code>supabase/question-flashcards.sql</code> been run?</p>
            </div>
        );
    }

    const sharing = !!sameAs.trim();
    const count = (s: string) => (
        <span className={`qcf-count ${s.trim().length > CARD_MAX ? 'over' : ''}`}>{s.trim().length}/{CARD_MAX}</span>
    );

    return (
        <div className="input-group qcf">
            <label>Flashcard <span className="qcf-optional">optional</span></label>
            <p className="qcf-hint">
                Students add this to Memotive with one click when they review the question. Only the point to remember:
                never the question, its options or the answer letter.
            </p>

            {all === null ? (
                <p className="qcf-hint">Loading…</p>
            ) : (
                <>
                    {sharedWith.length > 0 && !sharing && (
                        <div className="qcf-note">
                            <Link2 size={14} />
                            <div>
                                Shared with {sharedWith.length === 1 ? 'question' : `${sharedWith.length} questions`}{' '}
                                <strong>{sharedWith.slice(0, 5).join(', ')}{sharedWith.length > 5 ? '…' : ''}</strong>.
                                {separate ? ' Your changes will apply to this question only.' : ' Changes apply to all of them.'}
                                <label className="qcf-check">
                                    <input type="checkbox" checked={separate} onChange={e => setSeparate(e.target.checked)} />
                                    Give this question its own card instead
                                </label>
                            </div>
                        </div>
                    )}

                    <div className="qcf-field">
                        <div className="qcf-field-head"><span>Front</span>{!sharing && count(front)}</div>
                        {sharing ? (
                            <div className="qcf-readonly">{other ? <RichTextPreview text={other.front} /> : '—'}</div>
                        ) : (
                            <>
                                <RichTextToolbar textareaRef={frontRef} value={front} onChange={setFront} />
                                <textarea ref={frontRef} className="input qcf-text" rows={2} value={front} onChange={e => setFront(e.target.value)}
                                    placeholder="e.g. Where in the cell is the electron transport chain?" />
                            </>
                        )}
                    </div>

                    <div className="qcf-field">
                        <div className="qcf-field-head">
                            <span>Back</span>
                            {!sharing && draft && (
                                <button type="button" className="btn btn-ghost btn-sm" title="Fill the back with the explanation’s Summary to learn, to shorten and check"
                                    onClick={() => { if (!back.trim() || window.confirm('Replace the back with the Summary to learn?')) setBack(draft); }}>
                                    <Wand2 size={13} /> Draft from Summary to learn
                                </button>
                            )}
                            {!sharing && count(back)}
                        </div>
                        {sharing ? (
                            <div className="qcf-readonly">{other ? <RichTextPreview text={other.back} /> : '—'}</div>
                        ) : (
                            <>
                                <RichTextToolbar textareaRef={backRef} value={back} onChange={setBack} />
                                <textarea ref={backRef} className="input qcf-text" rows={3} value={back} onChange={e => setBack(e.target.value)}
                                    placeholder="e.g. In the inner mitochondrial membrane; its folds (cristae) add surface for ATP production." />
                            </>
                        )}
                    </div>

                    <div className="qcf-field">
                        <div className="qcf-field-head"><span>Or use the same card as question</span></div>
                        <input className="input" value={sameAs} onChange={e => setSameAs(e.target.value)} placeholder="Question ID, e.g. bio-gen-q12" />
                        {sharing && (
                            <p className={`qcf-hint ${other ? '' : 'warn'}`}>
                                {sameAs.trim() === questionId ? 'That’s this question.'
                                    : other ? 'This question will use that question’s card. Clear the box to write its own.'
                                        : 'That question has no flashcard yet.'}
                            </p>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
