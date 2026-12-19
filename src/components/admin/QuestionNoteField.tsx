'use client';

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { Link2, Wand2 } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import { RichTextToolbar, RichTextPreview } from '@/components/RichTextEditor';
import { summaryToLearn } from '@/lib/preparedCards';
import { adminGetQuestionNotes, adminSetQuestionNote, NOTE_MAX, QuestionNoteRow } from '@/lib/notive/questionNotes';
import './prepared-cards.css';

export interface QuestionNoteFieldHandle {
    /** Save the note for the (saved) question. Returns an error message, or null. */
    save: (questionId: string) => Promise<string | null>;
}

/**
 * "Notive note" in the question editor: a short explanation of that part of
 * the topic, which a student adds to Notive with one click when reviewing
 * the question. Optional. Questions with the same text share one note.
 */
export default function QuestionNoteField({ questionId: idProp, explanation, ref }: {
    /** The question's id; '' for a new question. Only its value when the editor opened is used. */
    questionId: string;
    explanation: string;
    ref?: Ref<QuestionNoteFieldHandle>;
}) {
    const supabase = useSupabase();
    const [questionId] = useState(idProp);
    const [all, setAll] = useState<QuestionNoteRow[] | null>(null);
    const [loadError, setLoadError] = useState(false);
    const [body, setBody] = useState('');
    const textRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        let cancelled = false;
        adminGetQuestionNotes(supabase)
            .then(rows => {
                if (cancelled) return;
                setAll(rows);
                setBody(rows.find(r => r.question_id === questionId)?.body ?? '');
            })
            .catch(err => {
                console.error('Notive notes:', err);
                if (!cancelled) setLoadError(true);
            });
        return () => { cancelled = true; };
    }, [supabase, questionId]);

    const mine = all?.find(r => r.question_id === questionId) ?? null;
    const sharedWith = useMemo(
        () => mine ? (all ?? []).filter(r => r.note_id === mine.note_id && r.question_id !== questionId).map(r => r.question_id) : [],
        [all, mine, questionId],
    );
    const draft = useMemo(() => summaryToLearn(explanation), [explanation]);

    useImperativeHandle(ref, () => ({
        save: async (savedId: string) => {
            if (!all) return null; // never loaded: leave it as it is
            const text = body.trim();
            if (text === (mine?.body ?? '') && savedId === questionId) return null;
            if (!text && !mine) return null;
            try {
                await adminSetQuestionNote(supabase, savedId, text);
                return null;
            } catch (err) {
                return err instanceof Error ? err.message : 'Couldn’t save the Notive note.';
            }
        },
    }), [all, body, mine, questionId, supabase]);

    if (loadError) {
        return (
            <div className="input-group">
                <label>Notive note</label>
                <p className="qcf-hint">Couldn’t load the Notive note. Has <code>supabase/notive-question-notes.sql</code> been run?</p>
            </div>
        );
    }

    const len = body.trim().length;

    return (
        <div className="input-group qcf">
            <label>Notive note <span className="qcf-optional">optional</span></label>
            <p className="qcf-hint">
                A short explanation of this part of the topic, for students who don’t know it. They add it to Notive when they review
                the question; it goes on their page for the question’s topic. Never the question, its options or the answer letter.
            </p>
            {all === null ? (
                <p className="qcf-hint">Loading…</p>
            ) : (
                <>
                    {sharedWith.length > 0 && (
                        <div className="qcf-note">
                            <Link2 size={14} />
                            <div>
                                Same note as {sharedWith.length === 1 ? 'question' : `${sharedWith.length} questions`}{' '}
                                <strong>{sharedWith.slice(0, 5).join(', ')}{sharedWith.length > 5 ? '…' : ''}</strong>.
                                Changing it here changes it for this question only.
                            </div>
                        </div>
                    )}
                    <div className="qcf-field">
                        <div className="qcf-field-head">
                            <span>Note</span>
                            {draft && (
                                <button type="button" className="btn btn-ghost btn-sm" title="Fill the note with the explanation’s Summary to learn, to shorten and check"
                                    onClick={() => { if (!body.trim() || window.confirm('Replace the note with the Summary to learn?')) setBody(draft); }}>
                                    <Wand2 size={13} /> Draft from Summary to learn
                                </button>
                            )}
                            <span className={`qcf-count ${len > NOTE_MAX ? 'over' : ''}`}>{len}/{NOTE_MAX}</span>
                        </div>
                        <RichTextToolbar textareaRef={textRef} value={body} onChange={setBody} />
                        <textarea ref={textRef} className="input qcf-text" rows={3} value={body} onChange={e => setBody(e.target.value)}
                            placeholder="e.g. Carbohydrates are sugars and their polymers. Glucose is the main energy source; starch (plants) and glycogen (animals) store it." />
                        {body.trim() && (
                            <div className="qcf-readonly" aria-label="Preview"><RichTextPreview text={body} /></div>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
