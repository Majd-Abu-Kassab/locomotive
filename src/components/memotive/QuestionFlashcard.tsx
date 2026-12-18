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
    addQuestionFlashcard, deleteDeckIfEmpty, deleteNote, deleteTopicIfEmpty, getNote, getOrCreateDeck, getOrCreateTopic,
    getQuestionFlashcard, saveNote,
    DeckRow, FlashcardError, MemotiveAccessError, NoteRow, QuestionFlashcardStatus, TopicRow,
} from '@/lib/memotive/api';
import { NoteType, validateNote } from '@/lib/memotive/content';
import CardFace from './CardFace';
import './question-flashcard.css';

/** The student's card as shown here. */
interface Card {
    id: string;
    deckId: string;
    deck: string;
    topicId: string | null;
    topic: string | null;
    noteType: NoteType;
    front: string;
    back: string;
}

type Mode = 'button' | 'place' | 'view' | 'make' | 'edit';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const where = (c: Card) => c.topic ? `${c.deck} › ${c.topic}` : c.deck;

/**
 * "Add to Memotive" under a question in review (test review, My Mistakes),
 * shown only once the answer is on screen. The student first picks a
 * subject and a topic (pre-filled with the question's own), then the card
 * written by the Locomotive team is added there. A question without one
 * gets "Make a flashcard": the same picker and an empty form. The question
 * itself never goes into the card.
 */
export default function QuestionFlashcard({ questionId }: { questionId: string }) {
    const { user } = useAuth();
    const supabase = useSupabase();
    const { available, decks, topics, canAdd, refresh } = useMemotive();
    const { addToast } = useToast();

    const [status, setStatus] = useState<QuestionFlashcardStatus | null>(null);
    const [mode, setMode] = useState<Mode>('button');
    const [card, setCard] = useState<Card | null>(null);
    const [place, setPlace] = useState<Place | null>(null);
    /**
     * Added in this visit, so Undo is offered. Lists the subjects and topics
     * made for it, which Undo also removes if they're left empty.
     */
    const [justAdded, setJustAdded] = useState<{ decks: string[]; topics: string[] } | null>(null);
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

    const suggestion = { subject: status.subject, topic: status.topic };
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

    /** Open the subject/topic picker (with the card form if there's no prepared card). */
    const start = (next: 'place' | 'make') => {
        setError(null);
        if (!canAdd) { showError(new MemotiveAccessError('limit')); return; }
        setPlace(suggestedPlace(decks, topics, suggestion));
        setMode(next);
    };

    const addPrepared = async () => {
        if (!place) return;
        const target = resolvePlace(place, decks, topics, suggestion);
        if ('problem' in target) { setError(target.problem); return; }
        setBusy(true);
        setError(null);
        try {
            const res = await addQuestionFlashcard(supabase, questionId, target.subject, target.topic);
            setCard({
                id: res.note_id, deckId: res.deck_id, deck: res.deck, topicId: res.topic_id, topic: res.topic,
                noteType: res.note_type, front: res.front, back: res.back,
            });
            setJustAdded(res.added ? {
                decks: res.deck_created ? [res.deck_id] : [],
                topics: res.topic_created && res.topic_id ? [res.topic_id] : [],
            } : null);
            setStatus({ ...status, note_id: res.note_id, note_question_id: res.note_question_id });
            setMode('view');
            refresh();
        } catch (err) {
            if (err instanceof FlashcardError && err.reason === 'none') {
                // The team removed the card meanwhile: let them write one, where they chose.
                setStatus({ ...status, prepared: false });
                setMode('make');
            }
            if (err instanceof MemotiveAccessError) refresh();
            showError(err);
        } finally {
            setBusy(false);
        }
    };

    const openMine = async () => {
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
            setCard(fromNote(note, decks, topics, status.subject));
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
            // Topics first: a subject that goes takes its topics with it.
            for (const id of justAdded?.topics ?? []) await deleteTopicIfEmpty(supabase, id).catch(() => {});
            for (const id of justAdded?.decks ?? []) await deleteDeckIfEmpty(supabase, id).catch(() => {});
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

    /** Make the chosen subject and topic if needed. Returns what was made, for Undo. */
    const ensurePlace = async (target: Target) => {
        const made = { decks: [] as string[], topics: [] as string[] };
        let deck: DeckRow | undefined = target.deckId ? decks.find(d => d.id === target.deckId) : undefined;
        if (!deck) {
            const existed = decks.some(d => same(d.name, target.subject));
            deck = await getOrCreateDeck(supabase, user.id, target.subject);
            if (!existed) made.decks.push(deck.id);
        }
        let topic: TopicRow | null = null;
        if (target.topicId) topic = topics.find(t => t.id === target.topicId) ?? null;
        if (!topic && target.topic) {
            const deckId = deck.id;
            const existed = topics.some(t => t.deck_id === deckId && same(t.name, target.topic));
            topic = await getOrCreateTopic(supabase, user.id, deck.id, target.topic);
            if (!existed) made.topics.push(topic.id);
        }
        return { deck, topic, made };
    };

    const saveOwn = async (front: string, back: string) => {
        if (!place) return;
        const target = resolvePlace(place, decks, topics, suggestion);
        if ('problem' in target) { setError(target.problem); return; }
        setBusy(true);
        setError(null);
        try {
            const { deck, topic, made } = await ensurePlace(target);
            if (mode === 'edit' && card) {
                const saved = await saveNote(supabase, user.id, {
                    id: card.id, deck_id: deck.id, topic_id: topic?.id ?? null, note_type: card.noteType, front, back,
                });
                setCard({ ...card, deckId: deck.id, deck: deck.name, topicId: topic?.id ?? null, topic: topic?.name ?? null, front: saved.front, back: saved.back });
                // What the edit made goes too if this visit's add is undone.
                if (justAdded) setJustAdded({ decks: [...justAdded.decks, ...made.decks], topics: [...justAdded.topics, ...made.topics] });
                addToast('Card updated', 'success');
            } else {
                const saved = await saveNote(supabase, user.id, {
                    deck_id: deck.id, topic_id: topic?.id ?? null, note_type: 'basic', front, back, source_question_id: questionId,
                });
                setCard({
                    id: saved.id, deckId: deck.id, deck: deck.name, topicId: topic?.id ?? null, topic: topic?.name ?? null,
                    noteType: saved.note_type, front: saved.front, back: saved.back,
                });
                setJustAdded(made);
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

    const picker = place && (
        <PlacePicker value={place} onChange={setPlace} decks={decks} topics={topics} suggestion={suggestion} disabled={busy} />
    );

    let body: React.ReactNode;
    if (mode === 'place' && place) {
        body = (
            <div
                className="qf-card qf-form"
                onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setError(null); setMode('button'); } }}
            >
                <div className="qf-card-head">
                    <strong>Add to Memotive</strong>
                </div>
                <p className="qf-lead">Choose the subject and topic this card goes into.</p>
                {picker}
                {error && <div className="qf-error" role="alert">{error}</div>}
                <div className="qf-actions">
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={addPrepared}>
                        {busy ? <Loader2 size={14} className="qf-spin" /> : <Plus size={14} />} Add
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { setError(null); setMode('button'); }}>
                        Cancel
                    </button>
                </div>
            </div>
        );
    } else if ((mode === 'make' || (mode === 'edit' && card)) && place) {
        body = (
            <CardForm
                title={mode === 'edit' ? 'Edit card' : 'Make a flashcard'}
                picker={picker}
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
                    <span className="qf-chip">{where(card)}</span>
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
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => {
                            setError(null);
                            setPlace(placeOf(card, decks, topics));
                            setMode('edit');
                        }}
                    >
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
                    onClick={has ? openMine : () => start(status.prepared ? 'place' : 'make')}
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

function fromNote(n: NoteRow, decks: DeckRow[], topics: TopicRow[], fallback: string): Card {
    return {
        id: n.id, deckId: n.deck_id, deck: decks.find(d => d.id === n.deck_id)?.name ?? fallback,
        topicId: n.topic_id, topic: topics.find(t => t.id === n.topic_id)?.name ?? null,
        noteType: n.note_type, front: n.front, back: n.back,
    };
}

/**
 * The picker set to where the card is. A subject or topic made a moment ago
 * may not be in the lists yet: it's then given by name, and found again on save.
 */
function placeOf(c: Card, decks: DeckRow[], topics: TopicRow[]): Place {
    const deckKnown = decks.some(d => d.id === c.deckId);
    const topicKnown = !c.topicId || (deckKnown && topics.some(t => t.id === c.topicId));
    return {
        subject: deckKnown ? c.deckId : NEW,
        newSubject: deckKnown ? '' : c.deck,
        topic: topicKnown ? c.topicId ?? '' : NEW,
        newTopic: topicKnown ? '' : c.topic ?? '',
    };
}

// ===== Subject and topic picker =====
const NEW = '__new__';
const SUGGESTED = '__suggested__';

/**
 * The picker's state. subject: a deck id, SUGGESTED (the question's subject,
 * which the student doesn't have yet) or NEW (typed in newSubject).
 * topic: a topic id, '' for none, SUGGESTED or NEW (typed in newTopic).
 */
interface Place {
    subject: string;
    newSubject: string;
    topic: string;
    newTopic: string;
}

interface Suggestion {
    subject: string;
    topic: string | null;
}

/** Where the card goes, by name; deckId/topicId when it's one the student has. topic '' = none. */
interface Target {
    deckId?: string;
    subject: string;
    topicId?: string;
    topic: string;
}

/** The question's subject is the chosen one (as an existing subject or a new one). */
function isSuggestedSubject(subject: string, decks: DeckRow[], s: Suggestion) {
    return subject === SUGGESTED || same(decks.find(d => d.id === subject)?.name ?? '\0', s.subject);
}

/** The topic to pre-select for a subject: the question's topic when it's the question's subject, else none. */
function topicFor(subject: string, decks: DeckRow[], topics: TopicRow[], s: Suggestion): string {
    if (!s.topic || !isSuggestedSubject(subject, decks, s)) return '';
    const topic = s.topic;
    return topics.find(t => t.deck_id === subject && same(t.name, topic))?.id ?? SUGGESTED;
}

function suggestedPlace(decks: DeckRow[], topics: TopicRow[], s: Suggestion): Place {
    const subject = decks.find(d => same(d.name, s.subject))?.id ?? SUGGESTED;
    return { subject, newSubject: '', topic: topicFor(subject, decks, topics, s), newTopic: '' };
}

function resolvePlace(p: Place, decks: DeckRow[], topics: TopicRow[], s: Suggestion): Target | { problem: string } {
    const deck = decks.find(d => d.id === p.subject);
    const subject = deck ? deck.name : p.subject === SUGGESTED ? s.subject : p.newSubject.trim();
    if (!subject) return { problem: 'Name the new subject.' };

    const topicRow = topics.find(t => t.id === p.topic);
    const topic = topicRow ? topicRow.name
        : p.topic === SUGGESTED ? (s.topic ?? '')
            : p.topic === NEW ? p.newTopic.trim() : '';
    if (p.topic === NEW && !topic) return { problem: 'Name the new topic, or choose “No topic”.' };
    if (subject.length > 80 || topic.length > 80) return { problem: 'Subject and topic names can be up to 80 characters.' };

    return { deckId: deck?.id, subject, topicId: topicRow?.id, topic };
}

function PlacePicker({ value, onChange, decks, topics, suggestion, disabled }: {
    value: Place;
    onChange: (p: Place) => void;
    decks: DeckRow[];
    topics: TopicRow[];
    suggestion: Suggestion;
    disabled: boolean;
}) {
    const id = useId();
    const newSubjectRef = useRef<HTMLInputElement>(null);
    const newTopicRef = useRef<HTMLInputElement>(null);
    const hasSuggestedDeck = decks.some(d => same(d.name, suggestion.subject));
    const deckTopics = topics.filter(t => t.deck_id === value.subject);
    const offerSuggestedTopic = !!suggestion.topic
        && isSuggestedSubject(value.subject, decks, suggestion)
        && !deckTopics.some(t => same(t.name, suggestion.topic ?? ''));

    useEffect(() => { if (value.subject === NEW) newSubjectRef.current?.focus(); }, [value.subject]);
    useEffect(() => { if (value.topic === NEW) newTopicRef.current?.focus(); }, [value.topic]);

    return (
        <div className="qf-place">
            <div className="qf-field">
                <label className="qf-label" htmlFor={`${id}-subject`}>Subject</label>
                <select
                    id={`${id}-subject`}
                    className="select"
                    value={value.subject}
                    disabled={disabled}
                    onChange={e => onChange({
                        ...value, subject: e.target.value, topic: topicFor(e.target.value, decks, topics, suggestion), newTopic: '',
                    })}
                >
                    {decks.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                    {!hasSuggestedDeck && <option value={SUGGESTED}>{suggestion.subject} (new)</option>}
                    <option value={NEW}>+ New subject…</option>
                </select>
                {value.subject === NEW && (
                    <input
                        ref={newSubjectRef}
                        className="input qf-new"
                        aria-label="New subject name"
                        placeholder="e.g. Biology"
                        maxLength={80}
                        value={value.newSubject}
                        disabled={disabled}
                        onChange={e => onChange({ ...value, newSubject: e.target.value })}
                    />
                )}
            </div>
            <div className="qf-field">
                <label className="qf-label" htmlFor={`${id}-topic`}>Topic</label>
                <select
                    id={`${id}-topic`}
                    className="select"
                    value={value.topic}
                    disabled={disabled}
                    onChange={e => onChange({ ...value, topic: e.target.value })}
                >
                    <option value="">No topic</option>
                    {deckTopics.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    {offerSuggestedTopic && <option value={SUGGESTED}>{suggestion.topic} (new)</option>}
                    <option value={NEW}>+ New topic…</option>
                </select>
                {value.topic === NEW && (
                    <input
                        ref={newTopicRef}
                        className="input qf-new"
                        aria-label="New topic name"
                        placeholder="e.g. Cell biology"
                        maxLength={80}
                        value={value.newTopic}
                        disabled={disabled}
                        onChange={e => onChange({ ...value, newTopic: e.target.value })}
                    />
                )}
            </div>
        </div>
    );
}

/** The student's own card: where it goes, then front and back with the Memotive formula tools. */
function CardForm({ title, picker, initialFront, initialBack, saveLabel, busy, error, onSave, onCancel }: {
    title: string;
    picker: React.ReactNode;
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
            </div>
            {picker}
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
