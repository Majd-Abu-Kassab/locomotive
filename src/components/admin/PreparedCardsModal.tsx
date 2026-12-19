'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Download, Upload, Loader2 } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import { useToast } from '@/components/Toast';
import type { QuestionRow, QuestionSubjectRow, QuestionTopicRow } from '@/lib/api';
import {
    adminGetQuestionCards, adminImportQuestionCards, parseCardFile, summaryToLearn, toCsv, ParsedCardFile, QuestionCard,
} from '@/lib/preparedCards';
import { adminGetQuestionNotes, adminImportQuestionNotes } from '@/lib/notive/questionNotes';
import './prepared-cards.css';

const NO_TOPIC = 'No topic yet';

/**
 * Admin: how many questions have a prepared flashcard (per subject and
 * topic), a sheet to write cards outside the platform, and the import that
 * loads it back.
 */
export default function PreparedCardsModal({ questions, courses, subjects, topics, onClose }: {
    questions: QuestionRow[];
    courses: { id: string; name: string }[];
    subjects: QuestionSubjectRow[];
    topics: QuestionTopicRow[];
    onClose: () => void;
}) {
    const supabase = useSupabase();
    const { addToast } = useToast();
    const [cards, setCards] = useState<QuestionCard[] | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    /** Questions with a Notive explanation; null until loaded, or if notive-question-notes.sql hasn't run. */
    const [notes, setNotes] = useState<Map<string, string> | null>(null);
    const [course, setCourse] = useState(() => courses.find(c => questions.some(q => q.subject === c.name))?.name ?? '');
    const [file, setFile] = useState<{ name: string; parsed: ParsedCardFile } | null>(null);
    const [importing, setImporting] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);

    const load = () => Promise.all([
        adminGetQuestionCards(supabase)
            .then(c => { setCards(c); setLoadError(null); })
            .catch(err => setLoadError(err instanceof Error ? err.message : 'Couldn’t load the flashcards.')),
        adminGetQuestionNotes(supabase)
            .then(n => setNotes(new Map(n.map(x => [x.question_id, x.body]))))
            .catch(err => { console.error('Notive notes:', err); setNotes(null); }),
    ]);
    useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const byQuestion = useMemo(() => new Map((cards ?? []).map(c => [c.question_id, c])), [cards]);
    const topicById = useMemo(() => new Map(topics.map(t => [t.id, t])), [topics]);
    const subjectById = useMemo(() => new Map(subjects.map(s => [s.id, s])), [subjects]);

    // The course's questions with their subject and topic names, in the taxonomy's order.
    const rows = useMemo(() => {
        const order = (q: QuestionRow) => {
            const t = q.topic_id ? topicById.get(q.topic_id) : undefined;
            const s = t ? subjectById.get(t.subject_id) : undefined;
            return { q, subject: s?.name ?? NO_TOPIC, topic: t?.name ?? '', so: s?.sort_order ?? 1e9, to: t?.sort_order ?? 1e9 };
        };
        return questions.filter(q => !course || q.subject === course).map(order)
            .sort((a, b) => a.so - b.so || a.subject.localeCompare(b.subject) || a.to - b.to || a.topic.localeCompare(b.topic) || a.q.id.localeCompare(b.q.id));
    }, [questions, course, topicById, subjectById]);

    const groups = useMemo(() => {
        const out: { subject: string; total: number; done: number; topics: { topic: string; total: number; done: number }[] }[] = [];
        for (const r of rows) {
            let g = out.find(x => x.subject === r.subject);
            if (!g) out.push(g = { subject: r.subject, total: 0, done: 0, topics: [] });
            let t = g.topics.find(x => x.topic === r.topic);
            if (!t) g.topics.push(t = { topic: r.topic, total: 0, done: 0 });
            const has = byQuestion.has(r.q.id) ? 1 : 0;
            g.total++; g.done += has; t.total++; t.done += has;
        }
        return out;
    }, [rows, byQuestion]);
    const total = rows.length;
    const done = rows.filter(r => byQuestion.has(r.q.id)).length;
    const pct = (d: number, t: number) => t ? Math.round((d / t) * 100) : 0;
    const withNote = notes ? rows.filter(r => notes.has(r.q.id)).length : 0;

    const downloadSheet = () => {
        const sheet = [['question_id', 'course', 'subject', 'topic', 'front', 'back', 'notive_note']];
        for (const r of rows) {
            const c = byQuestion.get(r.q.id);
            sheet.push([r.q.id, r.q.subject, r.subject, r.topic, c?.front ?? '', c?.back ?? summaryToLearn(r.q.explanation), notes?.get(r.q.id) ?? '']);
        }
        const url = URL.createObjectURL(new Blob([toCsv(sheet)], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `flashcards-${(course || 'all-courses').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const pickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        try {
            setFile({ name: f.name, parsed: parseCardFile(await f.text(), f.name) });
        } catch {
            setFile({ name: f.name, parsed: { rows: [], notes: [], notWritten: 0, problems: ['Couldn’t read the file.'] } });
        }
    };

    const runImport = async () => {
        if (!file || (!file.parsed.rows.length && !file.parsed.notes.length)) return;
        setImporting(true);
        try {
            const res = file.parsed.rows.length ? await adminImportQuestionCards(supabase, file.parsed.rows) : { cards: 0, unknown: [] };
            const noteRes = file.parsed.notes.length ? await adminImportQuestionNotes(supabase, file.parsed.notes) : { notes: 0, unknown: [] };
            const missing = [...new Set([...res.unknown, ...noteRes.unknown])];
            const unknown = missing.length ? ` ${missing.length} question ID${missing.length === 1 ? ' wasn’t' : 's weren’t'} found: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}.` : '';
            const parts = [
                file.parsed.rows.length ? `${res.cards} question${res.cards === 1 ? '' : 's'} now have a flashcard` : '',
                file.parsed.notes.length ? `${noteRes.notes} ${file.parsed.rows.length ? '' : noteRes.notes === 1 ? 'question now has ' : 'questions now have '}a Notive note` : '',
            ].filter(Boolean).join(', ');
            addToast(`Imported: ${parts}.${unknown}`, missing.length ? 'warning' : 'success');
            setFile(null);
            await load();
        } catch (err) {
            addToast('Import failed: ' + (err instanceof Error ? err.message : 'unknown error'), 'error');
        } finally {
            setImporting(false);
        }
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 760, maxHeight: '90vh', overflowY: 'auto' }} role="dialog" aria-labelledby="pcm-title">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)' }}>
                    <h2 id="pcm-title" style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>Flashcards for questions</h2>
                    <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close"><X size={16} /></button>
                </div>
                <p className="qcf-hint" style={{ fontSize: 'var(--fs-sm)' }}>
                    Students add a question’s flashcard to Memotive with one click when they review it. Questions without one offer
                    “Make a flashcard”, an empty card for the student to write. Edit one question’s card in the question editor.
                </p>

                <div className="pcm-row" style={{ marginBottom: 'var(--space-4)' }}>
                    <label htmlFor="pcm-course" className="text-sm text-secondary">Course</label>
                    <select id="pcm-course" className="select" style={{ width: 'auto' }} value={course} onChange={e => setCourse(e.target.value)}>
                        <option value="">All courses</option>
                        {courses.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                    </select>
                </div>

                {loadError ? (
                    <p className="qcf-hint warn">{loadError} Has <code>supabase/question-flashcards.sql</code> been run?</p>
                ) : cards === null ? (
                    <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-6)' }}><Loader2 size={24} style={{ animation: 'spin 1s linear infinite' }} /></div>
                ) : (
                    <>
                        <div className="pcm-summary">
                            <span className="pcm-big">{pct(done, total)}%</span>
                            <span className="text-secondary">{done} of {total} question{total === 1 ? '' : 's'} have a flashcard</span>
                        </div>
                        {notes ? (
                            <p className="qcf-hint" style={{ marginTop: 0 }}>
                                {withNote} of {total} {total === 1 ? 'has' : 'have'} a Notive note ({pct(withNote, total)}%), the explanation students add to Notive.
                            </p>
                        ) : (
                            <p className="qcf-hint" style={{ marginTop: 0 }}>Notive notes aren’t set up yet: run <code>supabase/notive-question-notes.sql</code>.</p>
                        )}
                        {total > 0 && (
                            <table className="pcm-table">
                                <thead>
                                    <tr><th>Subject › Topic</th><th className="num">With a card</th><th style={{ width: '30%' }} aria-label="Share with a card" /></tr>
                                </thead>
                                <tbody>
                                    {groups.flatMap(g => [
                                        <tr key={g.subject} className="subject">
                                            <td>{g.subject}</td>
                                            <td className="num">{g.done} / {g.total}</td>
                                            <td><Meter value={pct(g.done, g.total)} label={`${g.subject}: ${pct(g.done, g.total)}%`} /></td>
                                        </tr>,
                                        ...(g.topics.length > 1 || g.topics[0]?.topic ? g.topics.map(t => (
                                            <tr key={`${g.subject}›${t.topic}`} className="topic">
                                                <td>{t.topic || NO_TOPIC}</td>
                                                <td className="num">{t.done} / {t.total}</td>
                                                <td><Meter value={pct(t.done, t.total)} label={`${t.topic || NO_TOPIC}: ${pct(t.done, t.total)}%`} /></td>
                                            </tr>
                                        )) : []),
                                    ])}
                                </tbody>
                            </table>
                        )}

                        <div className="pcm-section">
                            <h3>Write cards in bulk</h3>
                            <ol className="pcm-steps">
                                <li>Download the sheet: one row per question{course ? ` in ${course}` : ''}. Cards already written are filled in.</li>
                                <li>
                                    Write each card’s <strong>front</strong> and <strong>back</strong>, up to 300 characters each. For questions without a card,
                                    the back starts as the explanation’s Summary to learn: shorten it and have the subject lead check it.
                                </li>
                                <li>
                                    Optionally, write a <strong>notive_note</strong>: up to 300 characters explaining that part of the topic, for students who
                                    don’t know it. Students add it to their Notive page for the topic. An empty notive_note leaves the question’s note as it is.
                                </li>
                                <li>Upload it. Rows with no front get no card. Rows with the same front and back share one card; the same notive_note is shared too.</li>
                            </ol>
                            <div className="pcm-row">
                                <button className="btn btn-secondary btn-sm" onClick={downloadSheet} disabled={!total}><Download size={14} /> Download the sheet (CSV)</button>
                                <button className="btn btn-secondary btn-sm" onClick={() => fileRef.current?.click()}><Upload size={14} /> Upload CSV or JSON</button>
                                <input ref={fileRef} type="file" accept=".csv,.json,text/csv,application/json" hidden onChange={pickFile} />
                            </div>
                            {file && (
                                <div className="pcm-preview">
                                    <strong>{file.name}</strong>: {file.parsed.rows.length} card{file.parsed.rows.length === 1 ? '' : 's'}
                                    {file.parsed.notes.length > 0 && <> and {file.parsed.notes.length} Notive note{file.parsed.notes.length === 1 ? '' : 's'}</>} ready
                                    {file.parsed.notWritten > 0 && <>, {file.parsed.notWritten} row{file.parsed.notWritten === 1 ? '' : 's'} with no front (no card)</>}
                                    {file.parsed.problems.length > 0 && <>, {file.parsed.problems.length} that can’t be imported:</>}
                                    {file.parsed.problems.length > 0 && (
                                        <ul>
                                            {file.parsed.problems.slice(0, 8).map(p => <li key={p}>{p}</li>)}
                                            {file.parsed.problems.length > 8 && <li>…and {file.parsed.problems.length - 8} more</li>}
                                        </ul>
                                    )}
                                    <div className="pcm-row" style={{ marginTop: 'var(--space-3)' }}>
                                        <button className="btn btn-primary btn-sm" onClick={runImport} disabled={importing || (!file.parsed.rows.length && !file.parsed.notes.length)}>
                                            {importing ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Upload size={14} />}
                                            {' '}Import {file.parsed.rows.length} card{file.parsed.rows.length === 1 ? '' : 's'}
                                            {file.parsed.notes.length > 0 && <> and {file.parsed.notes.length} note{file.parsed.notes.length === 1 ? '' : 's'}</>}
                                        </button>
                                        <button className="btn btn-ghost btn-sm" onClick={() => setFile(null)} disabled={importing}>Cancel</button>
                                    </div>
                                </div>
                            )}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

function Meter({ value, label }: { value: number; label: string }) {
    return (
        <div className="pcm-meter" role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} aria-label={label} title={`${value}%`}>
            <span style={{ width: `${value}%` }} />
        </div>
    );
}
