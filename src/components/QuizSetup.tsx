'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Check, ChevronDown, HelpCircle, Loader2, ListChecks } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import {
    DIFFICULTIES, DIFFICULTY_LABELS, difficultyLabel, getQuizOverview, getQuizReviewList, startQuiz,
    type Difficulty, type QuestionRow, type QuizAttempt, type QuizOverview,
} from '@/lib/api';
import { RichTextPreview } from '@/components/RichTextEditor';
import './QuizSetup.css';

const LEVEL_DESCRIPTIONS: Record<Difficulty, string> = {
    easy: 'Core concepts and definitions. Good for a first pass.',
    medium: 'IMAT-level questions. Recommended for most students.',
    hard: 'Tricky options and multi-step reasoning.',
};
const PRESETS = [10, 20, 30];
/** The test page gives 100 seconds per question (the IMAT rule). */
const SECONDS_PER_QUESTION = 100;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Before a course quiz: the student picks the levels and how many questions,
 * then takes it in the full exam interface. Each question can be used in a
 * few quizzes (overview.useLimit); after that it's in the review list below
 * instead, with its answer (supabase/quiz-setup.sql).
 */
export default function QuizSetup({ lessonId, quizName }: { lessonId: string; quizName: string }) {
    const supabase = useSupabase();
    const router = useRouter();
    const [overview, setOverview] = useState<QuizOverview | null>(null);
    // The overview couldn't load: offer the whole quiz, as before.
    const [loadFailed, setLoadFailed] = useState(false);
    const [levels, setLevels] = useState<Difficulty[]>(DIFFICULTIES);
    const [count, setCount] = useState<number | 'all'>('all');
    const [custom, setCustom] = useState('');
    const [hint, setHint] = useState('');
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        getQuizOverview(supabase, lessonId).then(
            o => { if (!cancelled) setOverview(o); },
            err => {
                console.error('Error loading the quiz:', err);
                if (!cancelled) setLoadFailed(true);
            },
        );
        return () => { cancelled = true; };
    }, [supabase, lessonId]);

    useEffect(() => {
        if (!hint) return;
        const t = setTimeout(() => setHint(''), 1800);
        return () => clearTimeout(t);
    }, [hint]);

    // Levels with nothing left can't be chosen.
    const enabled = overview ? DIFFICULTIES.filter(d => overview.available[d] > 0) : [];
    // Always in the order Easy, Moderate, Difficult.
    const chosen = DIFFICULTIES.filter(d => levels.includes(d) && enabled.includes(d));
    const pool = overview ? chosen.reduce((sum, d) => sum + overview.available[d], 0) : 0;
    const customOn = custom !== '';
    const n = count === 'all' ? pool : Math.min(count, pool);
    const allOn = !customOn && n === pool;

    const toggleLevel = (d: Difficulty) => {
        if (chosen.includes(d)) {
            if (chosen.length === 1) { setHint('Choose at least one level.'); return; }
            setLevels(levels.filter(l => l !== d));
        } else {
            setLevels([...levels, d]);
        }
    };

    const pickPreset = (value: number | 'all') => { setCustom(''); setCount(value); };
    const typeCustom = (text: string) => {
        const digits = text.replace(/\D/g, '');
        if (!digits) { setCustom(''); setCount('all'); return; }
        const value = Math.max(1, Math.min(Number(digits), pool));
        setCustom(String(value));
        setCount(value);
    };

    const start = async () => {
        setStarting(true);
        setError(null);
        try {
            const { sessionId, questions } = await startQuiz(
                supabase, lessonId,
                loadFailed ? undefined : { levels: chosen, count: n < pool ? n : null },
            );
            if (!sessionId || questions.length === 0) {
                setError('These questions aren’t available any more. Refresh the page to see what’s left.');
                setStarting(false);
                return;
            }
            sessionStorage.setItem('test_session_id', sessionId);
            sessionStorage.setItem('test_questions', JSON.stringify(questions));
            // Timed: 100 s per question for the whole quiz (not per question).
            sessionStorage.setItem('test_mode', 'timed');
            sessionStorage.removeItem('test_timer_mode');
            sessionStorage.setItem('test_name', `${quizName} — Practice Quiz`);
            // Submitting completes this lesson, and the results lead back here.
            sessionStorage.setItem('test_lesson_id', lessonId);
            sessionStorage.setItem('test_return_url', window.location.pathname);
            router.push('/test/quiz');
        } catch (err) {
            console.error('Error starting quiz:', err);
            setError(err instanceof Error ? err.message : 'The quiz couldn’t start. Please try again.');
            setStarting(false);
        }
    };

    const startButton = (
        <button className="btn btn-primary btn-lg qs-start" onClick={start} disabled={starting}>
            {starting
                ? <><Loader2 size={18} style={{ animation: 'spin 1s linear infinite' }} /> Starting…</>
                : <>Start Quiz <ArrowRight size={18} /></>}
        </button>
    );
    const errorLine = error && <p role="alert" className="qs-error">{error}</p>;

    // The line under the title, and what goes below it.
    let sub: React.ReactNode = null;
    let body: React.ReactNode = null;
    if (loadFailed) {
        sub = 'Take this quiz in the full exam interface: timed, one question at a time, with a review at the end.';
        body = <div className="qs-solo">{startButton}{errorLine}</div>;
    } else if (!overview) {
        body = <div className="qs-solo"><Loader2 size={24} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)' }} /></div>;
    } else if (overview.total === 0) {
        sub = 'This quiz doesn’t have any questions yet. Check back soon.';
    } else if (enabled.length === 0) {
        sub = `You’ve used every question in this quiz ${overview.useLimit} times. They’re all in your review list below, with their answers and explanations.`;
    } else {
        const limit = overview.useLimit;
        sub = 'Set up your quiz, then take it in the full exam interface, one question at a time, with a review at the end.';
        body = (
            <>
                <div className="qs-setup">
                    <div className="qs-block">
                        <div className="qs-label"><b>Difficulty level</b><span>Pick one or more, e.g. Easy + Difficult</span></div>
                        <div className="qs-levels" role="group" aria-label="Difficulty level">
                            {DIFFICULTIES.map(d => {
                                const left = overview.available[d];
                                const on = chosen.includes(d);
                                return (
                                    <button
                                        key={d}
                                        type="button"
                                        className={`qs-level ${on ? 'on' : ''}`}
                                        onClick={() => toggleLevel(d)}
                                        disabled={left === 0}
                                        aria-pressed={on}
                                    >
                                        <span className="qs-level-top">
                                            <span className={`qs-bars ${d}`} aria-hidden="true"><i /><i /><i /></span>
                                            <span className="qs-level-name">{DIFFICULTY_LABELS[d]} <span className="qs-level-count">· {left}</span></span>
                                            <span className="qs-check" aria-hidden="true">{on && <Check size={12} strokeWidth={3} />}</span>
                                        </span>
                                        <span className="qs-level-desc">
                                            {left === 0 ? 'No questions left at this level.' : LEVEL_DESCRIPTIONS[d]}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                        <div className="qs-hint" aria-live="polite">{hint}</div>
                    </div>

                    <div className="qs-row">
                    <div className="qs-block">
                        <div className="qs-label"><b>Number of questions</b><span>Optional, all questions by default</span></div>
                        <div className="qs-count">
                            {PRESETS.filter(p => p < pool).map(p => (
                                <button key={p} type="button" className={`qs-chip ${!customOn && n === p ? 'on' : ''}`} onClick={() => pickPreset(p)}>
                                    {p}
                                </button>
                            ))}
                            <button type="button" className={`qs-chip ${allOn ? 'on' : ''}`} onClick={() => pickPreset('all')}>
                                All ({pool})
                            </button>
                            {pool > 1 && (
                                <label className={`qs-custom ${customOn ? 'on' : ''}`}>
                                    Custom
                                    <input
                                        inputMode="numeric"
                                        value={custom}
                                        placeholder={`1–${pool}`}
                                        onChange={e => typeCustom(e.target.value)}
                                        aria-label={`Number of questions, 1 to ${pool}`}
                                    />
                                </label>
                            )}
                        </div>
                    </div>

                    <div className="qs-block">
                        <div className="qs-label">
                            <b>{limit} uses per question</b>
                            {!overview.limited && <span>Admin accounts aren’t limited</span>}
                        </div>
                        <div className="qs-note">
                            <div className="qs-dots" aria-hidden="true">{Array.from({ length: limit }, (_, i) => <i key={i} />)}</div>
                            {overview.limited ? (
                                <p>
                                    <b>Each question can be used in {limit} quizzes.</b> Every quiz you submit counts as one use of each question in it, even the ones you skip.
                                    After {limit} uses, a question leaves your quizzes and moves to your review list, with its answer and explanation.
                                    {overview.usedUp > 0 && <> {plural(overview.usedUp, 'question')} of this quiz {overview.usedUp === 1 ? 'is' : 'are'} already there.</>}
                                </p>
                            ) : (
                                <p>
                                    <b>Students can use each question in {limit} quizzes.</b> Every quiz they submit counts as one use of each question in it, even the ones they skip.
                                    After {limit} uses, a question leaves their quizzes and moves to their review list, with its answer and explanation. Your own quizzes don’t count.
                                </p>
                            )}
                        </div>
                    </div>
                    </div>
                </div>

                <div className="qs-footer">
                    <div className="qs-summary">
                        <span className="qs-pill"><b>{chosen.length === DIFFICULTIES.length ? 'All levels' : chosen.map(d => DIFFICULTY_LABELS[d]).join(' + ')}</b></span>
                        <span className="qs-pill"><b>{n}</b> {n === 1 ? 'question' : 'questions'}</span>
                        <span className="qs-pill">≈ <b>{Math.max(1, Math.round(n * SECONDS_PER_QUESTION / 60))}</b> min</span>
                    </div>
                    {startButton}
                </div>
                {errorLine}
            </>
        );
    }

    // The setup lays out across the width on a wide panel (QuizSetup.css).
    const setup = !!overview && !loadFailed && enabled.length > 0;
    return (
        <div className={`qs ${setup ? 'is-setup' : ''}`}>
            <div className="qs-inner">
                <div className="qs-head">
                    <div className="qs-icon"><HelpCircle size={28} style={{ color: 'var(--color-success)' }} /></div>
                    <div>
                        <h3 className="qs-title">Practice Quiz — {quizName}</h3>
                        {sub && <p className="qs-sub">{sub}</p>}
                    </div>
                </div>
                {body}
                {overview?.limited && overview.usedUp > 0 && (
                    <ReviewList lessonId={lessonId} count={overview.usedUp} startOpen={enabled.length === 0} />
                )}
            </div>
        </div>
    );
}

/** The quiz's used-up questions, each with its answer and explanation. Loaded when opened. */
const optionLetter = (i: number) => String.fromCharCode(65 + i);

/** One past quiz attempt at a question: the date, the answer and the options struck out. */
function AttemptLine({ attempt, options, correct }: { attempt: QuizAttempt; options: number; correct: number }) {
    // Options removed from the question since are left out.
    const struck = (attempt.eliminated ?? []).filter(i => i >= 0 && i < options);
    return (
        <li>
            <span className="qs-review-attempt-date">
                {new Date(attempt.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
            </span>
            <span>
                {attempt.picked === null
                    ? 'Not answered'
                    : `Answered ${optionLetter(attempt.picked)}${attempt.picked === correct ? ' (correct)' : ''}`}
                {struck.length > 0 && ` · Eliminated ${struck.map(optionLetter).join(', ')}`}
                {struck.includes(correct) && <strong> · including the correct answer</strong>}
            </span>
        </li>
    );
}

function ReviewList({ lessonId, count, startOpen }: { lessonId: string; count: number; startOpen: boolean }) {
    const supabase = useSupabase();
    const [open, setOpen] = useState(startOpen);
    const [questions, setQuestions] = useState<(QuestionRow & { attempts: QuizAttempt[] })[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!open || questions) return;
        let cancelled = false;
        getQuizReviewList(supabase, lessonId).then(
            q => { if (!cancelled) setQuestions(q); },
            err => { if (!cancelled) setError(err instanceof Error ? err.message : 'Couldn’t load your review list.'); },
        );
        return () => { cancelled = true; };
    }, [open, questions, supabase, lessonId]);

    const block = (e: React.SyntheticEvent) => e.preventDefault();

    return (
        <div className="qs-review" onCopy={block} onCut={block} onContextMenu={block} onDragStart={block}>
            <button type="button" className="qs-review-toggle" onClick={() => setOpen(o => !o)} aria-expanded={open}>
                <ListChecks size={18} /> Review list <span>· {plural(count, 'question')} used up</span>
                <ChevronDown size={18} />
            </button>
            {open && (
                error ? (
                    <p className="text-sm" style={{ color: 'var(--color-danger)', marginTop: 'var(--space-3)' }}>{error}</p>
                ) : !questions ? (
                    <Loader2 size={20} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)', marginTop: 'var(--space-3)' }} />
                ) : (
                    <div className="qs-review-list">
                        {questions.map((q, i) => (
                            <div key={q.id} className="qs-review-q">
                                <div className="qs-review-q-head">
                                    <span>Question {i + 1}</span>
                                    <span className={`badge ${q.difficulty === 'easy' ? 'badge-success' : q.difficulty === 'hard' ? 'badge-danger' : 'badge-warning'}`}>
                                        {difficultyLabel(q.difficulty)}
                                    </span>
                                </div>
                                <RichTextPreview text={q.stem} />
                                {q.image_url && (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={q.image_url} alt="Question diagram" draggable={false} />
                                )}
                                <ul className="qs-review-options">
                                    {q.options.map((opt, k) => (
                                        <li key={k} className={k === q.correct_answer ? 'correct' : ''}>
                                            <span className="qs-review-letter">
                                                {k === q.correct_answer ? <Check size={14} strokeWidth={3} /> : String.fromCharCode(65 + k)}
                                            </span>
                                            <span><RichTextPreview text={typeof opt === 'string' && /^[A-E]\) /.test(opt) ? opt.substring(3) : String(opt)} /></span>
                                        </li>
                                    ))}
                                </ul>
                                {q.attempts.length > 0 && (
                                    <div className="qs-review-attempts">
                                        <b>Your quizzes</b>
                                        <ul>
                                            {q.attempts.map((a, k) => <AttemptLine key={k} attempt={a} options={q.options.length} correct={q.correct_answer} />)}
                                        </ul>
                                    </div>
                                )}
                                {q.explanation && (
                                    <div className="qs-review-expl">
                                        <b>Explanation</b>
                                        <RichTextPreview text={q.explanation} />
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )
            )}
        </div>
    );
}
