'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import {
    Clock, Flag, FlagOff, AlertTriangle, StickyNote, ChevronLeft, ChevronRight, Send, X, Loader2,
    ArrowLeft, Check, Eye, EyeOff
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useSupabase } from '@/contexts/SupabaseContext';
import { useAbortController, isAbortError } from '@/hooks/useAbortController';
import { submitTest, getTestReview, markTopicComplete, startCustomTest, difficultyLabel, TestQuestion, TestOutcome } from '@/lib/api';
import { RichTextPreview } from '@/components/RichTextEditor';
import { useToast } from '@/components/Toast';
import './test-sim.css';

type AnswerState = { [qIndex: number]: number | null };
type MarkedState = { [qIndex: number]: boolean };
type NoteState = { [qIndex: number]: string };
/** The score as the server marked it. */
type Score = { correct: number; incorrect: number; unanswered: number; score: number; maxScore: number };

export default function TestSimulationPage() {
    const router = useRouter();
    const { user } = useAuth();
    const supabase = useSupabase();
    const { getSignal } = useAbortController();
    const { addToast } = useToast();
    // Without answers until the test is submitted (the server sends them then).
    const [questions, setQuestions] = useState<TestQuestion[]>([]);
    const [testMode, setTestMode] = useState<'timed' | 'untimed'>('timed');
    const [testName, setTestName] = useState('Practice Test');
    const [loading, setLoading] = useState(true);
    const [currentQ, setCurrentQ] = useState(0);
    const [answers, setAnswers] = useState<AnswerState>({});
    const [marked, setMarked] = useState<MarkedState>({});
    const [notes, setNotes] = useState<NoteState>({});
    const [showNotes, setShowNotes] = useState(false);
    const [showReport, setShowReport] = useState(false);
    const [timeLeft, setTimeLeft] = useState(100 * 60);
    const [submitted, setSubmitted] = useState(false);
    // After submitting: false = results summary, true = walking back through the exam
    const [reviewing, setReviewing] = useState(false);
    const [perQuestionTimer, setPerQuestionTimer] = useState(false);
    const [highlightMode, setHighlightMode] = useState(false);
    // Set once the server has marked the test (or for a past test, its saved score).
    const [outcome, setOutcome] = useState<Score | null>(null);
    // Why marking failed (e.g. the connection dropped); the student can retry.
    const [submitError, setSubmitError] = useState<string | null>(null);
    // Why the questions couldn't load.
    const [loadError, setLoadError] = useState<string | null>(null);
    const [startTime] = useState(Date.now());
    // Set when reviewing a past test from Previous Tests (its date taken).
    const [pastDate, setPastDate] = useState<string | null>(null);
    // A course quiz: its lesson page, for "Back to Quiz" on the results.
    const [returnUrl, setReturnUrl] = useState<string | null>(null);
    // A course quiz: how many of its questions this submit used up.
    const [usedUpNow, setUsedUpNow] = useState(0);
    const { testId } = useParams<{ testId: string }>();

    // Load questions from sessionStorage or fallback to DB.
    // The loader CONSUMES the sessionStorage handoff (it deletes the keys after
    // reading), so it must run exactly once. React Strict Mode (dev) and any
    // dependency change would otherwise re-run it: the second pass finds the
    // keys already cleared and silently drops into the random fallback,
    // replacing the intended quiz questions. This ref guards against that.
    const didLoadRef = useRef(false);
    const lessonIdRef = useRef<string | null>(null);
    // The server's id for this test: submitting marks exactly the questions it handed out.
    const sessionIdRef = useRef<string | null>(null);
    // Time taken, fixed when the test is submitted (kept for a retry).
    const durationRef = useRef('');
    // When the time runs out. The clock is read from this rather than
    // counted down tick by tick: phones and tablets pause a page in the
    // background, and a counted clock would pause with it.
    const deadlineRef = useRef<number | null>(null);
    const startClock = useCallback((seconds: number) => {
        deadlineRef.current = Date.now() + seconds * 1000;
        setTimeLeft(seconds);
    }, []);
    useEffect(() => {
        if (didLoadRef.current) return;
        didLoadRef.current = true;
        async function load() {
            // /test/review?result=<id>: reopen a past test, already submitted,
            // straight into its results and review (from Previous Tests).
            const pastId = testId === 'review' ? new URLSearchParams(window.location.search).get('result') : null;
            if (pastId) {
                const past = await getTestReview(supabase, pastId);
                if (past) {
                    setQuestions(past.questions);
                    setAnswers(Object.fromEntries(past.answers.map((a, i) => [i, a])));
                    setTestName(past.result.name);
                    setTestMode(past.result.mode);
                    setPastDate(past.result.date);
                    setOutcome({
                        correct: past.result.correct,
                        incorrect: past.result.incorrect,
                        unanswered: past.result.unanswered,
                        score: Number(past.result.score),
                        maxScore: Number(past.result.max_score),
                    });
                    setSubmitted(true);
                }
                setLoading(false);
                return;
            }

            const stored = sessionStorage.getItem('test_questions');
            const storedSession = sessionStorage.getItem('test_session_id');
            const storedMode = sessionStorage.getItem('test_mode') as 'timed' | 'untimed' | null;
            const storedName = sessionStorage.getItem('test_name');
            const perQ = sessionStorage.getItem('test_timer_mode') === 'per-question';
            // Set when started from a lesson's quiz: submitting completes that lesson.
            lessonIdRef.current = sessionStorage.getItem('test_lesson_id');
            sessionStorage.removeItem('test_lesson_id');
            const storedReturn = sessionStorage.getItem('test_return_url');
            sessionStorage.removeItem('test_return_url');

            if (stored && storedSession) {
                const parsed = JSON.parse(stored);
                sessionIdRef.current = storedSession;
                setQuestions(parsed);
                if (storedMode) setTestMode(storedMode);
                if (storedName) setTestName(storedName);
                setPerQuestionTimer(perQ);
                setReturnUrl(storedReturn);
                if (storedMode === 'untimed') setTimeLeft(0);
                else if (perQ) startClock(100); // 100s for the first question
                else startClock(parsed.length * 100); // 100 seconds per question (IMAT rule)
                // Clean up
                sessionStorage.removeItem('test_questions');
                sessionStorage.removeItem('test_session_id');
                sessionStorage.removeItem('test_mode');
                sessionStorage.removeItem('test_name');
                sessionStorage.removeItem('test_timer_mode');
            } else {
                // Fallback (e.g. the page was reloaded): 10 random questions.
                lessonIdRef.current = null;
                const signal = getSignal();
                try {
                    const started = await startCustomTest(supabase, { pick: null, difficulty: 'all', source: 'all', count: 10 });
                    if (signal.aborted) return;
                    sessionIdRef.current = started.sessionId;
                    setQuestions(started.questions);
                    startClock(started.questions.length * 100);
                } catch (err) {
                    if (isAbortError(err)) return;
                    console.error('Error fetching fallback questions:', err);
                    setLoadError(err instanceof Error ? err.message : null);
                }
            }
            setLoading(false);
        }
        load();
    }, [supabase, getSignal, testId, startClock]);

    // No copying questions out or pasting answers in, for as long as the test
    // page is open (exam, results and review). Covers keyboard shortcuts,
    // menus, right-click and dragging text. The Memotive panel, which can be
    // open alongside, keeps normal clipboard use for the student's own cards.
    // Selection itself is switched off in test-sim.css, except in highlight mode.
    const lastBlockToastRef = useRef(0);
    const notifyBlocked = useCallback((message: string) => {
        const now = Date.now();
        if (now - lastBlockToastRef.current > 3000) {
            lastBlockToastRef.current = now;
            addToast(message, 'warning');
        }
    }, [addToast]);
    useEffect(() => {
        const inMemotive = (target: EventTarget | null) => {
            const el = target instanceof Element ? target : (target as Node | null)?.parentElement;
            return !!el?.closest('.mm-panel');
        };
        const block = (e: Event) => {
            if (inMemotive(e.target)) return;
            e.preventDefault();
            if (e.type === 'copy' || e.type === 'cut' || e.type === 'paste') {
                notifyBlocked('Copying and pasting are turned off during tests.');
            }
        };
        const events = ['copy', 'cut', 'paste', 'contextmenu', 'dragstart', 'drop'];
        events.forEach(type => document.addEventListener(type, block));
        return () => events.forEach(type => document.removeEventListener(type, block));
    }, [notifyBlocked]);

    // Screen shield: black out the test whenever its window isn't in front
    // (another app or tab, or a screenshot tool taking focus), and while the
    // Windows/Cmd key is held, since that key starts most desktop screenshot
    // shortcuts (Win+Shift+S, Cmd+Shift+3/4/5) and the page sees it first.
    // The timer keeps running, so leaving to look something up costs time.
    // Phone screenshot buttons never reach a web page, so those can't be stopped.
    // Printing is blocked here (Ctrl/Cmd+P) and in test-sim.css (browser menu).
    const [away, setAway] = useState(false);
    const [screenshotKey, setScreenshotKey] = useState(false);
    useEffect(() => {
        const isOsKey = (e: KeyboardEvent) => e.key === 'Meta' || e.key === 'OS';
        const onBlur = () => setAway(true);
        const onFocus = () => { setAway(false); setScreenshotKey(false); };
        const onVisibility = () => { if (document.hidden) setAway(true); };
        const onKeyDown = (e: KeyboardEvent) => {
            if (isOsKey(e)) setScreenshotKey(true);
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
                e.preventDefault();
                notifyBlocked('Printing is turned off during tests.');
            }
        };
        const onKeyUp = (e: KeyboardEvent) => {
            if (isOsKey(e)) setScreenshotKey(false);
            // Print Screen only reaches the page after the capture, so the
            // most we can do is overwrite a full-screen copy on the clipboard.
            if (e.key === 'PrintScreen') {
                navigator.clipboard?.writeText('').catch(() => {});
                notifyBlocked('Screenshots aren’t allowed during tests.');
            }
        };
        // If the key-up got lost (focus moved mid-shortcut), the next pointer
        // movement without the key held clears the shield.
        const onPointerMove = (e: PointerEvent) => { if (!e.metaKey) setScreenshotKey(false); };

        window.addEventListener('blur', onBlur);
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('keyup', onKeyUp);
        window.addEventListener('pointermove', onPointerMove);
        return () => {
            window.removeEventListener('blur', onBlur);
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('pointermove', onPointerMove);
        };
    }, [notifyBlocked]);

    // Timer: the time left until the deadline, checked every second and as
    // soon as the student comes back to the page (e.g. from another app).
    useEffect(() => {
        if (submitted || testMode === 'untimed') return;
        const tick = () => {
            if (deadlineRef.current === null) return;
            setTimeLeft(Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000)));
        };
        const timer = setInterval(tick, 1000);
        document.addEventListener('visibilitychange', tick);
        window.addEventListener('focus', tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', tick);
            window.removeEventListener('focus', tick);
        };
    }, [submitted, testMode]);

    const formatTime = useCallback((seconds: number) => {
        const m = Math.floor(seconds / 60);
        const s = seconds % 60;
        return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }, []);

    const selectAnswer = (qIndex: number, optionIndex: number) => {
        if (submitted) return;
        setAnswers(prev => ({
            ...prev,
            [qIndex]: prev[qIndex] === optionIndex ? null : optionIndex,
        }));
    };

    const toggleMark = (qIndex: number) => {
        setMarked(prev => ({ ...prev, [qIndex]: !prev[qIndex] }));
    };

    // Core submit — no confirmation (used by the button confirm-wrapper and by
    // the per-question timer's auto-submit on the last question).
    const doSubmit = async () => {
        if (submitted) return;
        setSubmitted(true);
        const elapsed = Math.round((Date.now() - startTime) / 1000);
        durationRef.current = `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`;
        await markTest();
    };

    // The server marks the test and saves the result, then sends the answers
    // and explanations for the review. Safe to retry: a test is marked once.
    const markTest = async () => {
        setSubmitError(null);
        try {
            if (!sessionIdRef.current) throw new Error('This test can’t be found. Start it again.');
            const marked = await submitTest(supabase, {
                sessionId: sessionIdRef.current,
                answers: questions.map((_, i) => answers[i] ?? null),
                name: testName,
                duration: durationRef.current,
                mode: testMode,
            });
            applyOutcome(marked);
            if (user && lessonIdRef.current) {
                await markTopicComplete(supabase, user.id, lessonIdRef.current);
            }
        } catch (err) {
            console.error('Error submitting test:', err);
            setSubmitError(err instanceof Error ? err.message : 'Your test couldn’t be marked.');
        }
    };

    const applyOutcome = (o: TestOutcome) => {
        const key = new Map(o.key.map(k => [k.id, k]));
        // A question deleted from the bank while the test was open isn't
        // marked, so it leaves the review too (answers, flags, notes follow).
        const kept = questions.flatMap((q, i) => key.has(q.id) ? [{ q, i }] : []);
        if (kept.length !== questions.length) {
            const remap = <T,>(state: Record<number, T>) => Object.fromEntries(kept.map(({ i }, j) => [j, state[i]]));
            setAnswers(remap(answers));
            setMarked(remap(marked));
            setNotes(remap(notes));
        }
        setQuestions(kept.map(({ q }) => ({ ...q, ...key.get(q.id) })));
        setOutcome({ correct: o.correct, incorrect: o.incorrect, unanswered: o.unanswered, score: o.score, maxScore: o.maxScore });
        setUsedUpNow(o.usedUpNow);
    };

    const handleSubmit = () => {
        if (!submitted && confirm('Are you sure you want to submit? You cannot change your answers after submission.')) {
            doSubmit();
        }
    };

    // Per-question timer: give each question a fresh 100s when it becomes active.
    useEffect(() => {
        if (perQuestionTimer && !submitted) startClock(100);
    }, [currentQ, perQuestionTimer, submitted, startClock]);

    // Whole-test timer: when the time runs out the test is handed in as it
    // is, like the real IMAT (no confirmation).
    useEffect(() => {
        if (loading || submitted || testMode !== 'timed' || perQuestionTimer || questions.length === 0 || timeLeft > 0) return;
        addToast('Time’s up. Your test has been handed in.', 'info', 6000);
        doSubmit();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, submitted, testMode, perQuestionTimer, questions.length, timeLeft]);

    // Per-question timer: when a question's time runs out, advance to the next
    // one (or auto-submit if it was the last).
    useEffect(() => {
        if (!perQuestionTimer || submitted || timeLeft > 0) return;
        if (currentQ < questions.length - 1) {
            setCurrentQ(q => q + 1);
        } else {
            doSubmit();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [perQuestionTimer, submitted, timeLeft, currentQ, questions.length]);

    // Start every question at the top: the page on phones, and both panes of
    // the desktop split view (which scroll on their own).
    const questionPaneRef = useRef<HTMLDivElement>(null);
    const answersPaneRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        window.scrollTo(0, 0);
        questionPaneRef.current?.scrollTo(0, 0);
        answersPaneRef.current?.scrollTo(0, 0);
    }, [reviewing, currentQ]);

    const openReview = (qIndex: number) => {
        setCurrentQ(qIndex);
        setHighlightMode(false);
        setReviewing(true);
    };

    const getQuestionStatus = (i: number) => {
        if (outcome) {
            if (answers[i] === undefined || answers[i] === null) return 'unanswered';
            return answers[i] === questions[i].correct_answer ? 'correct' : 'incorrect';
        }
        if (marked[i]) return 'marked';
        if (answers[i] !== undefined && answers[i] !== null) return 'answered';
        return 'unanswered';
    };

    const handleTextSelection = () => {
        if (!highlightMode) return;
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0 && selection.toString().trim()) {
            const range = selection.getRangeAt(0);
            const span = document.createElement('span');
            span.className = 'text-highlight';
            range.surroundContents(span);
            selection.removeAllRanges();
        }
    };

    if (loading) {
        return (
            <div className="test-sim" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
                <Loader2 size={32} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)' }} />
            </div>
        );
    }

    if (questions.length === 0) {
        return (
            <div className="test-sim" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', gap: 'var(--space-4)' }}>
                {testId === 'review' ? (
                    <>
                        <h2>Couldn’t open this test</h2>
                        <p className="text-secondary">It may have been deleted, or its questions were removed from the bank.</p>
                        <button className="btn btn-primary" onClick={() => router.push('/previous-tests')}>Back to Previous Tests</button>
                    </>
                ) : (
                    <>
                        <h2>No questions available</h2>
                        <p className="text-secondary">{loadError || 'Try adjusting your filters or add more questions to the database.'}</p>
                        <button className="btn btn-primary" onClick={() => router.push('/create-test')}>Back to Create Test</button>
                    </>
                )}
            </div>
        );
    }

    const q = questions[currentQ];
    const result = outcome;

    // Submitted, waiting for the server to mark it (or marking failed).
    if (submitted && !result) {
        return (
            <div className="test-results-page">
                <div className="test-results-card animate-scale-in" style={{ textAlign: 'center' }}>
                    {submitError ? (
                        <>
                            <h1 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, marginBottom: 'var(--space-2)' }}>
                                Your test couldn’t be marked
                            </h1>
                            <p className="text-secondary" style={{ marginBottom: 'var(--space-6)' }}>
                                {submitError} Your answers are still here: check your connection and try again.
                            </p>
                            <button className="btn btn-primary btn-lg" onClick={markTest}>
                                <Send size={18} /> Try again
                            </button>
                        </>
                    ) : (
                        <>
                            <Loader2 size={32} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)', margin: '0 auto var(--space-4)' }} />
                            <p className="text-secondary">Marking your test…</p>
                        </>
                    )}
                </div>
            </div>
        );
    }

    if (submitted && result && !reviewing) {
        return (
            <div className="test-results-page">
                <div className="test-results-card animate-scale-in">
                    <h1 style={{ fontSize: 'var(--fs-3xl)', fontWeight: 700, marginBottom: 'var(--space-2)', textAlign: 'center' }}>
                        {pastDate ? testName : 'Test Complete! 🎉'}
                    </h1>
                    <p style={{ textAlign: 'center', color: 'var(--text-secondary)', marginBottom: 'var(--space-8)' }}>
                        {pastDate
                            ? `Taken ${new Date(pastDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
                            : 'Here are your results'}
                    </p>

                    <div className="results-score-circle">
                        <div className="score-circle">
                            <span className="score-number">{result.score.toFixed(1)}</span>
                            <span className="score-total">/ {result.maxScore.toFixed(1)}</span>
                        </div>
                    </div>

                    <div className="results-breakdown">
                        <div className="results-stat correct">
                            <span className="results-stat-value">{result.correct}</span>
                            <span className="results-stat-label">Correct (+{(result.correct * 1.5).toFixed(1)})</span>
                        </div>
                        <div className="results-stat incorrect">
                            <span className="results-stat-value">{result.incorrect}</span>
                            <span className="results-stat-label">Incorrect ({(result.incorrect * -0.4).toFixed(1)})</span>
                        </div>
                        <div className="results-stat skipped">
                            <span className="results-stat-value">{result.unanswered}</span>
                            <span className="results-stat-label">Unanswered (0.0)</span>
                        </div>
                    </div>

                    <div style={{ marginTop: 'var(--space-6)', marginBottom: 'var(--space-6)' }}>
                        <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)' }}>IMAT Scoring</h3>
                        <div className="card-glass" style={{ padding: 'var(--space-4)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-2)', fontSize: 'var(--fs-sm)' }}>
                                <span className="text-secondary">Correct ({result.correct} × 1.5)</span>
                                <span style={{ color: 'var(--color-success)' }}>+{(result.correct * 1.5).toFixed(1)}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-2)', fontSize: 'var(--fs-sm)' }}>
                                <span className="text-secondary">Incorrect ({result.incorrect} × -0.4)</span>
                                <span style={{ color: 'var(--color-danger)' }}>{(result.incorrect * -0.4).toFixed(1)}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-2)', fontSize: 'var(--fs-sm)' }}>
                                <span className="text-secondary">Unanswered ({result.unanswered} × 0)</span>
                                <span>0.0</span>
                            </div>
                            <div className="divider" style={{ margin: 'var(--space-3) 0' }} />
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-md)', fontWeight: 600 }}>
                                <span>Total Score</span>
                                <span style={{ color: 'var(--brand-accent-light)' }}>{result.score.toFixed(1)}</span>
                            </div>
                        </div>
                    </div>

                    {usedUpNow > 0 && !pastDate && (
                        <p className="card-glass text-sm" style={{ padding: 'var(--space-3) var(--space-4)', marginBottom: 'var(--space-6)', color: 'var(--text-secondary)' }}>
                            {usedUpNow === 1 ? '1 question' : `${usedUpNow} questions`} from this quiz {usedUpNow === 1 ? 'has' : 'have'} now been used in {usedUpNow === 1 ? 'its' : 'their'} last quiz.
                            {usedUpNow === 1 ? ' It has' : ' They have'} moved to the quiz’s review list, with {usedUpNow === 1 ? 'its answer' : 'their answers'} and {usedUpNow === 1 ? 'explanation' : 'explanations'}.
                        </p>
                    )}

                    {/* Review entry: jump to any question, or step through the whole exam */}
                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-2)' }}>Review your exam</h3>
                    <p className="text-secondary" style={{ fontSize: 'var(--fs-sm)', marginBottom: 'var(--space-4)' }}>
                        Go back through every question with your answer, the correct answer and the explanation. Tap a number to jump straight to it.
                    </p>
                    <div className="results-q-grid">
                        {questions.map((_, i) => (
                            <button
                                key={i}
                                className={`test-q-btn ${getQuestionStatus(i)}`}
                                onClick={() => openReview(i)}
                                title={`Review question ${i + 1}`}
                            >
                                {i + 1}
                            </button>
                        ))}
                    </div>
                    <button className="btn btn-primary btn-lg" style={{ width: '100%', marginTop: 'var(--space-4)' }} onClick={() => openReview(0)}>
                        <Eye size={18} /> Review Exam
                    </button>

                    <div style={{ display: 'flex', gap: 'var(--space-4)', marginTop: 'var(--space-8)' }}>
                        {pastDate ? (
                            <button className="btn btn-secondary btn-lg" style={{ flex: 1 }} onClick={() => router.push('/previous-tests')}>
                                Back to Previous Tests
                            </button>
                        ) : (
                            <button className="btn btn-secondary btn-lg" style={{ flex: 1 }} onClick={() => router.push('/dashboard')}>
                                Back to Dashboard
                            </button>
                        )}
                        {returnUrl && !pastDate ? (
                            <button className="btn btn-secondary btn-lg" style={{ flex: 1 }} onClick={() => router.push(returnUrl)}>
                                Back to Quiz
                            </button>
                        ) : (
                            <button className="btn btn-secondary btn-lg" style={{ flex: 1 }} onClick={() => router.push('/create-test')}>
                                Take Another Test
                            </button>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    // Past the results screen, a submitted test is always being reviewed:
    // same exam layout, read-only, with the marking and explanations shown.
    const review = submitted;
    const userAnswer = answers[currentQ];
    const verdict = review ? getQuestionStatus(currentQ) : null;

    return (
        <div className={`test-sim ${highlightMode ? 'highlighting' : ''}`}>
            {(away || screenshotKey) && (
                <div className="test-shield" role="alert">
                    <EyeOff size={36} />
                    <strong>Test hidden</strong>
                    <span>
                        {screenshotKey
                            ? 'Screenshots aren’t allowed during tests. Let go of the key to continue.'
                            : review
                                ? 'Come back to this window to keep reviewing.'
                                : 'Come back to this window to continue. Your timer is still running.'}
                    </span>
                </div>
            )}

            {/* Top Bar */}
            <div className="test-topbar">
                <div className="test-topbar-left">
                    {review ? (
                        <button className="btn btn-ghost btn-sm" onClick={() => setReviewing(false)}>
                            <ArrowLeft size={16} /> Results
                        </button>
                    ) : (
                        <button className="btn btn-ghost btn-sm" onClick={() => router.push('/dashboard')} aria-label="Exit" title="Exit">
                            <X size={16} /> <span className="test-btn-label">Exit</span>
                        </button>
                    )}
                    <span className="test-title">{review ? `${testName} · Review` : testName}</span>
                </div>
                {review && result && (
                    <div className="test-review-score">
                        {result.score.toFixed(1)} <span>/ {result.maxScore.toFixed(1)}</span>
                    </div>
                )}
                {!review && testMode === 'timed' && (
                    <div className="test-timer" style={{ color: (perQuestionTimer ? timeLeft <= 10 : timeLeft < 300) ? 'var(--color-danger)' : (perQuestionTimer && timeLeft <= 30) ? 'var(--color-warning)' : 'var(--text-primary)' }}>
                        <Clock size={18} style={{ animation: perQuestionTimer && timeLeft <= 10 ? 'pulse 1s infinite' : 'none' }} />
                        <span>{perQuestionTimer ? `${timeLeft}s` : formatTime(timeLeft)}</span>
                    </div>
                )}
                <div className="test-topbar-right">
                    {!review && (
                        <button
                            className={`btn btn-sm ${highlightMode ? 'btn-primary' : 'btn-ghost'}`}
                            onClick={() => setHighlightMode(!highlightMode)}
                            title="Highlight Mode"
                            aria-label="Highlight mode"
                        >
                            🖍️ <span className="test-btn-label">Highlight</span>
                        </button>
                    )}
                    <button className="btn btn-ghost btn-sm" onClick={() => setShowNotes(!showNotes)} aria-label="Notes" title="Notes">
                        <StickyNote size={16} /> <span className="test-btn-label">Notes</span>
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setShowReport(true)} aria-label="Report a problem" title="Report a problem">
                        <AlertTriangle size={16} /> <span className="test-btn-label">Report</span>
                    </button>
                    {!review && (
                        <button className="btn btn-primary btn-sm" onClick={handleSubmit}>
                            <Send size={16} /> Submit
                        </button>
                    )}
                </div>
                {!review && perQuestionTimer && (
                    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, background: 'var(--border-primary)' }}>
                        <div style={{
                            height: '100%',
                            width: `${Math.max(0, (timeLeft / 100) * 100)}%`,
                            background: timeLeft <= 10 ? 'var(--color-danger)' : timeLeft <= 30 ? 'var(--color-warning)' : 'var(--brand-accent)',
                            transition: 'width 1s linear, background var(--transition-fast)',
                        }} />
                    </div>
                )}
            </div>

            {/* Main Area */}
            <div className="test-body">
                <div className="test-question-area" onMouseUp={handleTextSelection}>
                    <div className="test-question-header">
                        <div className="test-q-number">
                            Question {currentQ + 1} of {questions.length}
                        </div>
                        <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                            <span className="badge badge-accent">{q.subject}</span>
                            <span className={`badge ${q.difficulty === 'easy' ? 'badge-success' : q.difficulty === 'hard' ? 'badge-danger' : 'badge-warning'}`}>
                                {difficultyLabel(q.difficulty)}
                            </span>
                        </div>
                    </div>

                    {/* On wide screens these two panes sit side by side (see test-sim.css) */}
                    <div className="test-pane test-pane-question" ref={questionPaneRef}>
                        {verdict && (
                            <div className={`test-review-verdict ${verdict}`}>
                                {verdict === 'correct' ? 'Correct · +1.5' : verdict === 'incorrect' ? 'Incorrect · −0.4' : 'Unanswered · 0'}
                                {marked[currentQ] && <span className="test-review-flag"><Flag size={12} /> You flagged this one</span>}
                            </div>
                        )}

                        <div className="test-question-stem">
                            <RichTextPreview text={q.stem} />
                            {q.image_url && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img className="test-question-image" src={q.image_url} alt="Question diagram" />
                            )}
                        </div>
                    </div>

                    <div className="test-pane-answers">
                        <div className="test-pane test-pane-scroll" ref={answersPaneRef}>
                            <div className="test-options">
                                {q.options.map((opt, i) => {
                                    const isKey = review && i === q.correct_answer;
                                    const isWrongPick = review && i === userAnswer && i !== q.correct_answer;
                                    const reviewClass = review ? `review ${isKey ? 'correct' : ''} ${isWrongPick ? 'incorrect' : ''}` : '';
                                    return (
                                        <button
                                            key={i}
                                            className={`test-option ${!review && userAnswer === i ? 'selected' : ''} ${reviewClass}`}
                                            onClick={() => selectAnswer(currentQ, i)}
                                            disabled={review}
                                        >
                                            <span className="test-option-letter">
                                                {isKey ? <Check size={16} /> : isWrongPick ? <X size={16} /> : String.fromCharCode(65 + i)}
                                            </span>
                                            <span><RichTextPreview text={typeof opt === 'string' && opt.match(/^[A-E]\) /) ? opt.substring(3) : String(opt)} /></span>
                                            {isKey && (
                                                <span className="test-option-tag">{userAnswer === i ? 'Your answer · Correct' : 'Correct answer'}</span>
                                            )}
                                            {isWrongPick && <span className="test-option-tag">Your answer</span>}
                                        </button>
                                    );
                                })}
                            </div>

                            {review ? (
                                q.explanation && (
                                    <div className="test-question-actions">
                                        <div className="test-explanation">
                                            <div className="test-explanation-label">Explanation</div>
                                            <RichTextPreview text={q.explanation} />
                                        </div>
                                    </div>
                                )
                            ) : (
                                <div className="test-question-actions">
                                    <button className={`btn btn-sm ${marked[currentQ] ? 'btn-primary' : 'btn-ghost'}`} onClick={() => toggleMark(currentQ)}>
                                        {marked[currentQ] ? <><FlagOff size={14} /> Unmark</> : <><Flag size={14} /> Mark for Review</>}
                                    </button>
                                </div>
                            )}
                        </div>

                        <div className="test-nav-buttons">
                            <button className="btn btn-secondary" disabled={currentQ === 0} onClick={() => setCurrentQ(prev => prev - 1)}>
                                <ChevronLeft size={16} /> Previous
                            </button>
                            <button className="btn btn-primary" disabled={currentQ === questions.length - 1} onClick={() => setCurrentQ(prev => prev + 1)}>
                                Next <ChevronRight size={16} />
                            </button>
                        </div>
                    </div>
                </div>

                {showNotes && (
                    <div className="test-notes-panel animate-slide-in">
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-3)' }}>
                            <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600 }}>Notes - Q{currentQ + 1}</h3>
                            <button className="btn btn-ghost btn-sm" onClick={() => setShowNotes(false)}><X size={14} /></button>
                        </div>
                        <textarea
                            className="input"
                            style={{ height: '200px', resize: 'vertical' }}
                            placeholder="Add your notes here..."
                            value={notes[currentQ] || ''}
                            onChange={(e) => setNotes(prev => ({ ...prev, [currentQ]: e.target.value }))}
                        />
                    </div>
                )}
            </div>

            {/* Bottom Question Nav */}
            <div className="test-bottom-bar">
                <div className="test-q-grid">
                    {questions.map((_, i) => (
                        <button
                            key={i}
                            className={`test-q-btn ${getQuestionStatus(i)} ${i === currentQ ? 'current' : ''}`}
                            onClick={() => setCurrentQ(i)}
                        >
                            {i + 1}
                        </button>
                    ))}
                </div>
                <div className="test-q-legend">
                    {review ? (
                        <>
                            <span><span className="legend-dot correct" /> Correct</span>
                            <span><span className="legend-dot incorrect" /> Incorrect</span>
                            <span><span className="legend-dot unanswered" /> Unanswered</span>
                        </>
                    ) : (
                        <>
                            <span><span className="legend-dot answered" /> Answered</span>
                            <span><span className="legend-dot marked" /> Marked</span>
                            <span><span className="legend-dot unanswered" /> Unanswered</span>
                        </>
                    )}
                </div>
            </div>

            {/* Report Modal */}
            {showReport && (
                <div className="modal-overlay" onClick={() => setShowReport(false)}>
                    <div className="modal" onClick={e => e.stopPropagation()}>
                        <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, marginBottom: 'var(--space-4)' }}>
                            Report Question {currentQ + 1}
                        </h2>
                        <div className="input-group" style={{ marginBottom: 'var(--space-4)' }}>
                            <label>Issue Type</label>
                            <select className="select">
                                <option>Incorrect answer</option>
                                <option>Unclear wording</option>
                                <option>Missing information</option>
                                <option>Other</option>
                            </select>
                        </div>
                        <div className="input-group" style={{ marginBottom: 'var(--space-6)' }}>
                            <label>Details</label>
                            <textarea className="input" placeholder="Describe the issue..." style={{ height: '120px' }} />
                        </div>
                        <div style={{ display: 'flex', gap: 'var(--space-3)', justifyContent: 'flex-end' }}>
                            <button className="btn btn-secondary" onClick={() => setShowReport(false)}>Cancel</button>
                            <button className="btn btn-primary" onClick={() => setShowReport(false)}>Submit Report</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
