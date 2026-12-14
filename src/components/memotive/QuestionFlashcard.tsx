'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { Brain, Check, Loader2, Pencil, Plus, Undo2, X } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useSupabase } from '@/contexts/SupabaseContext';
import { useMemotive } from '@/contexts/MemotiveContext';
import { useToast } from '@/components/Toast';
import { RichTextPreview, RichTextToolbar } from '@/components/RichTextEditor';
import {
    addQuestionFlashcard, deleteDeckIfEmpty, deleteNote, getNote, getOrCreateDeck, getQuestionFlashcard, saveNote,
    FlashcardError, MemotiveAccessError, NoteRow, QuestionFlashcardStatus,
} from '@/lib/memotive/api';
import { NoteType, validateNote } from '@/lib/memotive/content';
import CardFace from './CardFace';
import './question-flashcard.css';

/** The student's card as shown here. */
interface Card {
    id: string;
    deckId: string;
    deck: string;
    noteType: NoteType;
    front: string;
    back: string;
}

type Mode = 'button' | 'view' | 'make' | 'edit';

const fromNote = (n: NoteRow, deck: string): Card => ({
    id: n.id, deckId: n.deck_id, deck, noteType: n.note_type, front: n.front, back: n.back,
});

/**
 * "Add to Memotive" under a question in review (test review, My Mistakes),
 * shown only once the answer is on screen. One click adds the card written
 * by the Locomotive team; a question without one gets "Make a flashcard",
 * an empty form with the subject filled in. The question itself never goes
 * into the card.
 */
export default function QuestionFlashcard({ questionId }: { questionId: string }) {
    const { user } = useAuth();
    const supabase = useSupabase();
    const { available, decks, refresh } = useMemotive();
    const { addToast } = useToast();

    const [status, setStatus] = useState<QuestionFlashcardStatus | null>(null);
    const [mode, setMode] = useState<Mode>('button');
    const [card, setCard] = useState<Card | null>(null);
    /** Added in this visit: Undo is offered. deckCreated: Undo also removes the subject if it's left empty. */
    const [justAdded, setJustAdded] = useState<{ deckCreated: boolean } | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<React.ReactNode>(null);

    useEffect(() => {
        if (!available || !user) return;
        let cancelled = false;
        getQuestionFlashcard(supabase, questionId)
            .then(s => { if (!cancelled) setStatus(s); })
            .catch(err => console.error('Flashcard status:', err));
        return () => { cancelled = true; };
    }, [supabase, questionId, available, user]);

    if (!available || !user || !status) return null;

    const deckName = (id: string | null, fallback: string) => decks.find(d => d.id === id)?.name ?? fallback;
    const fromHere = status.note_question_id === questionId;

    const showError = (err: unknown) => {
        if (err instanceof MemotiveAccessError && err.reason === 'limit') {
            setError(<>
                {err.message} Delete a card in Memotive to free a spot, or{' '}
                <Link href="/upgrade#plans">unlock unlimited cards</Link>.
            </>);
        } else {
            setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
        }
    };

    const addPrepared = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await addQuestionFlashcard(supabase, questionId);
            setCard({ id: res.note_id, deckId: res.deck_id, deck: res.deck, noteType: res.note_type, front: res.front, back: res.back });
            setJustAdded(res.added ? { deckCreated: res.deck_created } : null);
            setStatus({ ...status, note_id: res.note_id, note_question_id: res.note_question_id });
            setMode('view');
            refresh();
        } catch (err) {
            if (err instanceof FlashcardError && err.reason === 'none') {
                setStatus({ ...status, prepared: false });
                setMode('make');
            }
            showError(err);
        } finally {
            setBusy(false);
        }
    };

    const openMine = async () => {
        if (mode === 'view') { setMode('button'); return; }
        if (!status.note_id) return;
        setBusy(true);
        setError(null);
        try {
            const note = await getNote(supabase, status.note_id);
            if (!note) {
                // Deleted in Memotive meanwhile.
                setStatus({ ...status, note_id: null, note_question_id: null });
                return;
            }
            setCard(fromNote(note, deckName(note.deck_id, status.subject)));
            setMode('view');
        } catch (err) {
            showError(err);
        } finally {
            setBusy(false);
        }
    };

    const undo = async () => {
        if (!card) return;
        setBusy(true);
        setError(null);
        try {
            await deleteNote(supabase, card.id);
            if (justAdded?.deckCreated) await deleteDeckIfEmpty(supabase, card.deckId).catch(() => {});
            setStatus({ ...status, note_id: null, note_question_id: null });
            setCard(null);
            setJustAdded(null);
            setMode('button');
            addToast('Card removed from Memotive.', 'success');
            refresh();
        } catch (err) {
            showError(err);
        } finally {
            setBusy(false);
        }
    };

    const saveOwn = async (front: string, back: string) => {
        setBusy(true);
        setError(null);
        try {
            if (mode === 'edit' && card) {
                const saved = await saveNote(supabase, user.id, { id: card.id, deck_id: card.deckId, note_type: card.noteType, front, back });
                setCard({ ...card, front: saved.front, back: saved.back });
                addToast('Card updated', 'success');
            } else {
                const existed = decks.some(d => d.name.trim().toLowerCase() === status.subject.trim().toLowerCase());
                const deck = await getOrCreateDeck(supabase, user.id, status.subject);
                const saved = await saveNote(supabase, user.id, {
                    deck_id: deck.id, note_type: 'basic', front, back, source_question_id: questionId,
                });
                setCard(fromNote(saved, deck.name));
                setJustAdded({ deckCreated: !existed });
                setStatus({ ...status, note_id: saved.id, note_question_id: questionId });
            }
            setMode('view');
            refresh();
        } catch (err) {
            if (err instanceof MemotiveAccessError) refresh();
            showError(err);
        } finally {
            setBusy(false);
        }
    };

    let body: React.ReactNode;
    if (mode === 'make' || (mode === 'edit' && card)) {
        body = (
            <CardForm
                title={mode === 'edit' ? 'Edit card' : 'Make a flashcard'}
                subject={mode === 'edit' && card ? card.deck : status.subject}
                initialFront={mode === 'edit' && card ? card.front : ''}
                initialBack={mode === 'edit' && card ? card.back : ''}
                saveLabel={mode === 'edit' ? 'Save' : 'Add'}
                busy={busy}
                error={error}
                onSave={saveOwn}
                onCancel={() => { setError(null); setMode(mode === 'edit' ? 'view' : 'button'); }}
            />
        );
    } else if (mode === 'view' && card) {
        body = (
            <div className="qf-card">
                <div className="qf-card-head">
                    <strong>{justAdded ? 'Added to Memotive' : fromHere ? 'In Memotive' : 'Already in Memotive'}</strong>
                    <span className="qf-chip">{card.deck}</span>
                </div>
                {card.noteType === 'basic' ? (
                    <>
                        <div className="qf-label">Front</div>
                        <div className="qf-face"><RichTextPreview text={card.front} /></div>
                        <div className="qf-label">Back</div>
                        <div className="qf-face"><RichTextPreview text={card.back} /></div>
                    </>
                ) : (
                    <div className="qf-face"><CardFace note={{ note_type: card.noteType, front: card.front, back: card.back }} ord={0} side="answer" /></div>
                )}
                {!justAdded && !fromHere && (
                    <p className="qf-hint">You added this card from another question that tests the same point.</p>
                )}
                {error && <div className="qf-error" role="alert">{error}</div>}
                <div className="qf-actions">
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setError(null); setMode('edit'); }}>
                        <Pencil size={14} /> Edit
                    </button>
                    {justAdded ? (
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={undo}>
                            {busy ? <Loader2 size={14} className="qf-spin" /> : <Undo2 size={14} />} Undo
                        </button>
                    ) : (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMode('button')}>
                            <X size={14} /> Close
                        </button>
                    )}
                </div>
            </div>
        );
    } else {
        const has = !!status.note_id;
        body = (
            <>
                <button
                    type="button"
                    className={`btn ${has ? 'btn-secondary' : status.prepared ? 'btn-primary' : 'btn-secondary'} qf-button`}
                    disabled={busy}
                    aria-expanded={has ? false : undefined}
                    onClick={has ? openMine : status.prepared ? addPrepared : () => { setError(null); setMode('make'); }}
                >
                    {busy ? <Loader2 size={16} className="qf-spin" /> : has ? <Check size={16} /> : status.prepared ? <Brain size={16} /> : <Plus size={16} />}
                    {has ? (fromHere ? 'In Memotive' : 'Already in Memotive') : status.prepared ? 'Add to Memotive' : 'Make a flashcard'}
                </button>
                {error && <div className="qf-error" role="alert">{error}</div>}
            </>
        );
    }

    return <div className="qf">{body}</div>;
}

/** The student's own card: front and back, with the Memotive formula tools. */
function CardForm({ title, subject, initialFront, initialBack, saveLabel, busy, error, onSave, onCancel }: {
    title: string;
    subject: string;
    initialFront: string;
    initialBack: string;
    saveLabel: string;
    busy: boolean;
    error: React.ReactNode;
    onSave: (front: string, back: string) => void;
    onCancel: () => void;
}) {
    const [front, setFront] = useState(initialFront);
    const [back, setBack] = useState(initialBack);
    const [problem, setProblem] = useState<string | null>(null);
    const frontRef = useRef<HTMLTextAreaElement>(null);
    const backRef = useRef<HTMLTextAreaElement>(null);
    const id = useId();
    // Something would be lost on Cancel: typed text in a new card, any change to an existing one.
    const dirty = saveLabel === 'Add' ? !!(front.trim() || back.trim()) : front !== initialFront || back !== initialBack;

    useEffect(() => { frontRef.current?.focus({ preventScroll: true }); }, []);

    const save = () => {
        const p = validateNote('basic', front, back);
        setProblem(p);
        if (!p) onSave(front, back);
    };
    const cancel = () => {
        if (dirty && !window.confirm(
            saveLabel === 'Add' ? 'Discard this card? What you typed will be lost.' : 'Discard your changes to this card?',
        )) return;
        onCancel();
    };

    return (
        <div
            className="qf-card qf-form"
            onKeyDown={e => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
                if (e.key === 'Escape') { e.preventDefault(); cancel(); }
            }}
        >
            <div className="qf-card-head">
                <strong>{title}</strong>
                <span className="qf-chip">{subject}</span>
            </div>
            <label className="qf-label" htmlFor={`${id}-front`}>Front</label>
            <RichTextToolbar textareaRef={frontRef} value={front} onChange={setFront} />
            <textarea
                id={`${id}-front`}
                ref={frontRef}
                className="input qf-text"
                value={front}
                onChange={e => setFront(e.target.value)}
                placeholder="The question you want to be asked"
                rows={2}
            />
            <label className="qf-label" htmlFor={`${id}-back`}>Back</label>
            <RichTextToolbar textareaRef={backRef} value={back} onChange={setBack} />
            <textarea
                id={`${id}-back`}
                ref={backRef}
                className="input qf-text"
                value={back}
                onChange={e => setBack(e.target.value)}
                placeholder="The point to remember"
                rows={3}
            />
            {(problem || error) && <div className="qf-error" role="alert">{problem ?? error}</div>}
            <div className="qf-actions">
                <button type="button" className="btn btn-primary btn-sm" disabled={busy || (!front.trim() && !back.trim())} onClick={save}>
                    {busy && <Loader2 size={14} className="qf-spin" />} {saveLabel}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={cancel}>Cancel</button>
            </div>
        </div>
    );
}
