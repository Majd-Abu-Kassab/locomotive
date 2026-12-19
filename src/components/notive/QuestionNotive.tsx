'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, ExternalLink, Loader2, Lock, NotebookPen, Undo2, X } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useSupabase } from '@/contexts/SupabaseContext';
import { useToast } from '@/components/Toast';
import { RichTextPreview } from '@/components/RichTextEditor';
import { pageLink } from '@/lib/notive/doc';
import {
    addQuestionNote, getQuestionNoteStatus, undoQuestionNote,
    AddedQuestionNote, QuestionNoteError, QuestionNoteStatus,
} from '@/lib/notive/questionNotes';
import '@/components/memotive/question-flashcard.css';

/**
 * "Add to Notive" under a question in review (test review, My Mistakes),
 * next to "Add to Memotive", shown only once the answer is on screen and
 * only for questions the team wrote an explanation for. The explanation
 * goes on the page for the question's topic, in the subject's folder
 * (Biology › Carbohydrates); later explanations on that topic go on the
 * same page. Free Notive: a few adds in total, then it's locked.
 */
export default function QuestionNotive({ questionId }: { questionId: string }) {
    const { user } = useAuth();
    const supabase = useSupabase();
    const { addToast } = useToast();
    const [status, setStatus] = useState<QuestionNoteStatus | null>(null);
    const [added, setAdded] = useState<AddedQuestionNote | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<React.ReactNode>(null);

    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        getQuestionNoteStatus(supabase, questionId)
            .then(s => { if (!cancelled) setStatus(s); })
            .catch(err => console.error('Notive note status:', err));
        return () => { cancelled = true; };
    }, [supabase, questionId, user]);

    if (!user || !status || !status.prepared) return null;

    const free = status.access === 'free';
    const left = Math.max(0, status.limit - status.used);
    const locked = status.access === 'lapsed' || (free && left === 0);

    const lockedMessage = () => status.access === 'lapsed' ? (
        <>Your paid Notive has ended, so your notebook is read-only. <Link href="/upgrade#plans">Renew Notive</Link> to add notes again.</>
    ) : (
        <>
            You’ve used your {status.limit} free Notive notes. Adding the team’s explanations to your notebook comes with
            the Notive subscription: once it’s on, it’s there for every question. <Link href="/upgrade#plans">See Notive plans</Link>
        </>
    );

    const add = async () => {
        setError(null);
        if (locked) { setError(lockedMessage()); return; }
        setBusy(true);
        try {
            const r = await addQuestionNote(supabase, questionId);
            setAdded(r);
            setStatus({ ...status, access: r.access, used: r.used, limit: r.limit, pageId: r.pageId, pageTitle: r.pageTitle });
        } catch (err) {
            if (err instanceof QuestionNoteError && err.code === 'locked') {
                setStatus({ ...status, used: Math.max(status.used, status.limit) });
                setError(<>{lockedMessage()}</>);
            } else if (err instanceof QuestionNoteError && err.code === 'read_only') {
                setStatus({ ...status, access: 'lapsed' });
                setError(<>Your paid Notive has ended, so your notebook is read-only. <Link href="/upgrade#plans">Renew Notive</Link> to add notes again.</>);
            } else if (err instanceof QuestionNoteError && err.code === 'none') {
                setStatus({ ...status, prepared: false });
                addToast(err.message, 'error');
            } else {
                setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
            }
        } finally {
            setBusy(false);
        }
    };

    const undo = async () => {
        setBusy(true);
        setError(null);
        try {
            await undoQuestionNote(supabase, questionId);
            setAdded(null);
            setStatus({ ...status, pageId: null, pageTitle: null });
            addToast('Note removed from Notive.', 'success');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
        } finally {
            setBusy(false);
        }
    };

    if (added) {
        const where = added.folder ? `${added.folder} › ${added.pageTitle}` : added.pageTitle;
        return (
            <div className="qf qf-wide">
                <div className="qf-card">
                    <div className="qf-card-head">
                        <strong>{added.added ? 'Added to Notive' : 'Already in Notive'}</strong>
                        <span className="qf-chip">{where}</span>
                    </div>
                    <div className="qf-face"><RichTextPreview text={added.body} /></div>
                    {!added.added && (
                        <p className="qf-hint">You added this explanation from another question on the same point.</p>
                    )}
                    {added.added && free && (
                        <p className="qf-hint">
                            {left === 0
                                ? <>That was your last free Notive note. <Link href="/upgrade#plans">Get Notive</Link> to add more.</>
                                : <>{left} of {status.limit} free Notive {status.limit === 1 ? 'note' : 'notes'} left.</>}
                        </p>
                    )}
                    {error && <div className="qf-error" role="alert">{error}</div>}
                    <div className="qf-actions">
                        <Link href={pageLink(added.pageId)} className="btn btn-secondary btn-sm">
                            <ExternalLink size={14} /> Open page
                        </Link>
                        {added.added ? (
                            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={undo}>
                                {busy ? <Loader2 size={14} className="qf-spin" /> : <Undo2 size={14} />} Undo
                            </button>
                        ) : (
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdded(null)}>
                                <X size={14} /> Close
                            </button>
                        )}
                    </div>
                    {added.added && free && (
                        <p className="qf-hint qf-small">Undo takes the note out but doesn’t give the free note back.</p>
                    )}
                </div>
            </div>
        );
    }

    if (status.pageId) {
        return (
            <div className="qf">
                <Link href={pageLink(status.pageId)} className="btn btn-secondary qf-button" title={`Open “${status.pageTitle ?? 'the page'}” in Notive`}>
                    <Check size={16} /> In Notive
                </Link>
            </div>
        );
    }

    return (
        <div className={`qf ${error ? 'qf-wide' : ''}`}>
            <button
                type="button"
                className={`btn ${locked ? 'btn-secondary qf-locked' : 'btn-primary'} qf-button`}
                disabled={busy}
                aria-describedby={error ? `qn-msg-${questionId}` : undefined}
                onClick={add}
            >
                {busy ? <Loader2 size={16} className="qf-spin" /> : locked ? <Lock size={16} /> : <NotebookPen size={16} />}
                Add to Notive
                {free && !locked && <span className="qf-count">{left} free left</span>}
            </button>
            {error && <div className="qf-error" role="alert" id={`qn-msg-${questionId}`}>{error}</div>}
        </div>
    );
}
