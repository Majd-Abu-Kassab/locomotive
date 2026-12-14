import type { SupabaseClient } from '@supabase/supabase-js';
import { COURSE_CONTENT_BUCKET, uploadPath } from '@/lib/courseContent';
import { planLabel, type SubscriptionRow } from '@/lib/subscriptions';

function isAbort(error: any) {
    if (!error) return false;
    if (error.name === 'AbortError') return true;
    if (typeof error.message === 'string' && (
        error.message === 'AbortError' ||
        error.message.includes('AbortError') ||
        error.message.includes('aborted')
    )) return true;
    if (typeof error.details === 'string' && error.details.includes('AbortError')) return true;
    return false;
}

function throwIfAborted(error: unknown, signal?: AbortSignal): void {
    if (isAbort(error) || signal?.aborted) {
        throw (error instanceof Error ? error : new DOMException('Aborted', 'AbortError'));
    }
}

/**
 * Every row a query matches, not just the first 1000 (the most the API sends
 * per request). `page` runs the query for one range; give it a fixed order.
 */
async function allRows<T>(
    page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
    signal?: AbortSignal,
): Promise<T[]> {
    const PAGE = 1000;
    const rows: T[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await page(from, from + PAGE - 1);
        if (error) {
            throwIfAborted(error, signal);
            throw new Error(error.message);
        }
        rows.push(...(data ?? []));
        if ((data ?? []).length < PAGE) return rows;
    }
}

// ===== TYPES =====
export interface CourseWithModules {
    id: string;
    name: string;
    icon: string;
    color: string;
    description: string;
    total_lessons: number;
    total_questions: number;
    sort_order: number;
    /** False = view only: students see the course but can't buy it yet. Missing (column not added) counts as on sale. */
    on_sale?: boolean;
    modules: ModuleWithTopics[];
    completedLessons?: number;
    /** The course's subjects, in order; lessons are grouped by them in each module. */
    subjects: LessonSubject[];
}

/** A course subject (question_subjects), shared by its questions and lessons. */
export interface LessonSubject { id: string; name: string }

export interface ModuleWithTopics {
    id: string;
    course_id: string;
    name: string;
    sort_order: number;
    topics: TopicWithProgress[];
}

export interface TopicWithProgress {
    id: string;
    module_id: string;
    name: string;
    question_count: number;
    lesson_type: 'video' | 'pdf' | 'quiz';
    sort_order: number;
    completed: boolean;
    content_url?: string | null;
    content_type?: string | null;
    /** Students may download this lesson's file (off by default; slide decks always). */
    allow_download?: boolean;
    /** Optional text shown to students below the lesson's video, PDF or quiz. */
    description?: string | null;
    /** The subject it's grouped under in its module (supabase/lesson-subjects.sql); null = none. */
    subject_id?: string | null;
}

export interface QuestionRow {
    id: string;
    subject: string;
    topic: string;
    difficulty: 'easy' | 'medium' | 'hard';
    stem: string;
    options: string[];
    correct_answer: number;
    explanation: string;
    source: 'official-imat' | 'locomotive-original' | 'italian-medical';
    year: number | null;
    image_url?: string | null;
    /** The quiz lesson (topics.id) this question is in; null = course bank only. */
    lesson_id?: string | null;
    /** Create Test topic (question_topics.id); null = untagged. */
    topic_id?: string | null;
}

export interface TestResultRow {
    id: string;
    user_id: string;
    name: string;
    date: string;
    duration: string;
    mode: 'timed' | 'untimed';
    total_questions: number;
    correct: number;
    incorrect: number;
    unanswered: number;
    score: number;
    max_score: number;
    subjects: string[];
    source: string;
}

export interface ScheduleEventRow {
    id: string;
    user_id: string;
    date: string;
    title: string;
    type: 'study' | 'test' | 'dayoff';
    duration: string;
}
export interface NotificationRow {
    id: string;
    user_id: string;
    title: string;
    message: string;
    type: string;
    link: string | null;
    is_read: boolean;
    created_at: string;
}

// ===== COURSES =====
export async function getCourses(supabase: SupabaseClient, userId?: string, signal?: AbortSignal): Promise<CourseWithModules[]> {
    // Run all database fetches concurrently to eliminate sequential lag
    const [{ data: coursesData }, { data: modulesData }, { data: topicsData }, { data: subjectsData }, { data: progressData }] = await Promise.all([
        supabase.from('courses').select('*').order('sort_order').abortSignal(signal!),
        supabase.from('modules').select('*').order('sort_order').abortSignal(signal!),
        supabase.from('topics').select('*').order('sort_order').abortSignal(signal!),
        supabase.from('question_subjects').select('id, course_id, name').order('sort_order').order('name').abortSignal(signal!),
        userId
            ? supabase.from('user_topic_progress')
                .select('topic_id, completed')
                .eq('user_id', userId)
                .eq('completed', true)
                .abortSignal(signal!)
            : Promise.resolve({ data: null as { topic_id: string; completed: boolean }[] | null }),
    ]);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const progressMap: Record<string, boolean> = {};
    if (progressData) {
        progressData.forEach((p) => { progressMap[p.topic_id] = true; });
    }

    if (!coursesData || !modulesData || !topicsData) return [];

    // Assemble nested structure
    return coursesData.map(course => {
        // No subjects (or no table yet) = lessons in their saved order, as before.
        const subjects: LessonSubject[] = (subjectsData ?? [])
            .filter(s => s.course_id === course.id)
            .map(s => ({ id: s.id, name: s.name }));
        const courseModules = modulesData
            .filter(m => m.course_id === course.id)
            .map(mod => {
                const moduleTopics: TopicWithProgress[] = topicsData
                    .filter(t => t.module_id === mod.id)
                    .map(topic => ({
                        ...topic,
                        completed: !!progressMap[topic.id],
                    }));
                // In the order students see them, so Previous/Next follow the subjects.
                return { ...mod, topics: groupLessonsBySubject(moduleTopics, subjects).flatMap(g => g.topics) };
            });

        const completedLessons = courseModules.reduce(
            (acc, mod) => acc + mod.topics.filter((t: TopicWithProgress) => t.completed).length, 0
        );

        return { ...course, modules: courseModules, completedLessons, subjects };
    });
}

/**
 * A module's lessons by subject: lessons with no subject first (no heading),
 * then each subject in the course's order. Within a group, by sort order.
 * Groups with no lessons are left out.
 */
export function groupLessonsBySubject<T extends { subject_id?: string | null; sort_order: number }>(
    topics: T[], subjects: LessonSubject[],
): { subject: LessonSubject | null; topics: T[] }[] {
    const ordered = [...topics].sort((a, b) => a.sort_order - b.sort_order);
    const known = new Set(subjects.map(s => s.id));
    return [
        { subject: null, topics: ordered.filter(t => !t.subject_id || !known.has(t.subject_id)) },
        ...subjects.map(s => ({ subject: s, topics: ordered.filter(t => t.subject_id === s.id) })),
    ].filter(g => g.topics.length > 0);
}

export async function getCourse(supabase: SupabaseClient, courseId: string, userId?: string, signal?: AbortSignal): Promise<CourseWithModules | null> {
    const courses = await getCourses(supabase, userId, signal);
    return courses.find(c => c.id === courseId) || null;
}

// ===== QUESTIONS IN TESTS =====
// Students never read the questions table (supabase/secure-questions.sql).
// The server hands out a test's questions without the answers, marks the
// test when it's submitted, and only then returns the answers.

/** A question as a student gets it: the answer and explanation come after submitting. */
export type TestQuestion = Omit<QuestionRow, 'correct_answer' | 'explanation'>
    & Partial<Pick<QuestionRow, 'correct_answer' | 'explanation'>>;

/** A test the server has handed out; sessionId is null when it had no questions. */
export interface StartedTest {
    sessionId: string | null;
    questions: TestQuestion[];
}

/** Options are stored as JSON text. */
function parseOptions<T extends { options: unknown }>(q: T): T {
    return typeof q.options === 'string' ? { ...q, options: JSON.parse(q.options) } : q;
}

// ===== DIFFICULTY =====
export type Difficulty = 'easy' | 'medium' | 'hard';
export const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];
/** The names everyone sees. The database keeps easy / medium / hard. */
export const DIFFICULTY_LABELS: Record<Difficulty, string> = { easy: 'Easy', medium: 'Moderate', hard: 'Difficult' };
export const difficultyLabel = (d: string) => DIFFICULTY_LABELS[d as Difficulty] ?? d;

// ===== COURSE QUIZZES: SETUP AND 4 USES PER QUESTION =====
// supabase/quiz-setup.sql. Each question can be used in a few quizzes
// (useLimit, 4). Every submitted quiz is one use of each question in it.
// After the last use a question leaves the student's quizzes and goes to the
// quiz's review list. Admins aren't limited.

/** What's left in a course quiz for the signed-in student. */
export interface QuizOverview {
    /** How many quizzes a question can be used in. */
    useLimit: number;
    /** False for admins: nothing runs out. */
    limited: boolean;
    total: number;
    /** Questions used up: in the review list, no longer in quizzes. */
    usedUp: number;
    /** Questions still available, per level. */
    available: Record<Difficulty, number>;
}

export async function getQuizOverview(supabase: SupabaseClient, lessonId: string): Promise<QuizOverview> {
    const { data, error } = await supabase.rpc('quiz_overview', { p_lesson_id: lessonId });
    if (error) throw new Error(error.message);
    return { useLimit: data.use_limit, limited: data.limited, total: data.total, usedUp: data.used_up, available: data.available };
}

/**
 * Starts a course quiz, if the student may open it. With a choice: only the
 * chosen levels and at most `count` questions (null = all), the least-used
 * first. Without: every question still available.
 */
export async function startQuiz(
    supabase: SupabaseClient,
    lessonId: string,
    choice?: { levels: Difficulty[]; count: number | null },
): Promise<StartedTest> {
    const { data, error } = await supabase.rpc('start_quiz', choice
        ? { p_lesson_id: lessonId, p_levels: choice.levels, p_count: choice.count }
        : { p_lesson_id: lessonId });
    if (error) throw new Error(error.message);
    return { sessionId: data.session_id, questions: (data.questions as TestQuestion[]).map(parseOptions) };
}

/** One past quiz attempt at a question: the option picked and the options struck. */
export interface QuizAttempt {
    date: string;
    /** null = not answered. */
    picked: number | null;
    /** null = taken before strike-out existed. */
    eliminated: number[] | null;
}

/**
 * A quiz's used-up questions for the signed-in student, with answers,
 * explanations and each of their past attempts at it (oldest first).
 */
export async function getQuizReviewList(supabase: SupabaseClient, lessonId: string): Promise<(QuestionRow & { attempts: QuizAttempt[] })[]> {
    const { data, error } = await supabase.rpc('quiz_review_list', { p_lesson_id: lessonId });
    if (error) throw new Error(error.message);
    return (data as (QuestionRow & { attempts?: QuizAttempt[] })[]).map(q => ({ ...parseOptions(q), attempts: q.attempts ?? [] }));
}

// ===== OPTION STRIKE-OUT: PERFORMANCE =====
// supabase/option-strikeout.sql. Counts over the student's answers since
// strike-out existed; the page works out the shares.
export interface EliminationCounts {
    /** Answers given since strike-out existed (incl. unanswered). */
    answers: number;
    /** Answered, and wrong. */
    wrong: number;
    /** Wrong, with the correct option struck. */
    wrong_struck_key: number;
    /** Wrong, with exactly 3 options struck and the correct one left. */
    wrong_from_two: number;
    /** Options struck. */
    struck: number;
    /** Options struck that were in fact wrong. */
    struck_wrong: number;
}
export interface EliminationStats {
    overall: EliminationCounts;
    /** Per question subject (Biology, Chemistry…; "Other" if untagged). */
    subjects: (EliminationCounts & { subject: string })[];
}

export async function getEliminationStats(supabase: SupabaseClient): Promise<EliminationStats> {
    const { data, error } = await supabase.rpc('my_elimination_stats');
    if (error) throw new Error(error.message);
    const zero: EliminationCounts = { answers: 0, wrong: 0, wrong_struck_key: 0, wrong_from_two: 0, struck: 0, struck_wrong: 0 };
    return { overall: { ...zero, ...data?.overall }, subjects: data?.subjects ?? [] };
}

// ===== MY MISTAKES =====
// supabase/my-mistakes.sql. Questions the student got wrong or skipped in
// submitted tests, worked out from their saved answers. Review only.
export type MistakeReason = 'unknown' | 'misread' | 'careless' | 'guessed' | 'time';
export type MistakeTab = 'to_review' | 'skipped' | 'understood';
export const MISTAKE_REASONS: { key: MistakeReason; label: string }[] = [
    { key: 'unknown', label: 'Didn’t know it' },
    { key: 'misread', label: 'Misread the question' },
    { key: 'careless', label: 'Careless' },
    { key: 'guessed', label: 'Guessed' },
    { key: 'time', label: 'Ran out of time' },
];

/** One row of the list: only the first line of the question. */
export interface MistakeItem {
    question_id: string;
    preview: string;
    /** The question goes on past the first line. */
    truncated: boolean;
    subject: string;
    topic: string | null;
    /** The test of the attempt shown (the latest wrong one, or latest skip). */
    test_name: string;
    at: string;
    kind: 'wrong' | 'skipped';
    tab: MistakeTab;
    times_wrong: number;
    reason: MistakeReason | null;
    eliminated_correct: boolean;
    later_correct: boolean;
    updated: boolean;
}
export interface MistakeCounts { to_review: number; skipped: number; understood: number }
export interface MistakePage {
    items: MistakeItem[];
    /** Per tab, with the other filters applied. */
    counts: MistakeCounts;
    /** Entries hidden because the student no longer has access. */
    locked: number;
}
export interface MistakeQuery {
    tab: MistakeTab;
    subject?: string | null;
    topicId?: string | null;
    testId?: string | null;
    /** A reason, or 'none' for no reason picked yet. */
    reason?: MistakeReason | 'none' | null;
    sort?: 'newest' | 'times_wrong';
    offset?: number;
    limit?: number;
}
export interface MistakeFilters {
    subjects: string[];
    topics: { id: string; name: string; subject: string }[];
    tests: { id: string; name: string; date: string }[];
}
/** One entry, opened: the whole question and the attempt shown. */
export interface MistakeEntry {
    question: QuestionRow;
    subject: string;
    topic: string | null;
    test_name: string;
    at: string;
    kind: 'wrong' | 'skipped';
    times_wrong: number;
    picked: number | null;
    /** Options struck on that attempt; null = taken before strike-out. */
    eliminated: number[] | null;
    eliminated_correct: boolean;
    later_correct: boolean;
    reason: MistakeReason | null;
    understood: boolean;
    updated: boolean;
}
export interface MistakeReasonCounts {
    /** Questions answered wrongly. */
    wrong: number;
    /** …with a reason picked: the ones the shares are worked out from. */
    counted: number;
    unknown: number;
    misread: number;
    careless: number;
    guessed: number;
    time: number;
    /** Counted ones where the correct option was struck. */
    eliminated_correct: number;
}
export interface MistakeReasonStats {
    overall: MistakeReasonCounts;
    subjects: (MistakeReasonCounts & { subject: string })[];
}

export async function getMistakes(supabase: SupabaseClient, q: MistakeQuery): Promise<MistakePage> {
    const { data, error } = await supabase.rpc('my_mistakes', {
        p_tab: q.tab,
        p_subject: q.subject ?? null,
        p_topic_id: q.topicId ?? null,
        p_test_id: q.testId ?? null,
        p_reason: q.reason ?? null,
        p_sort: q.sort ?? 'newest',
        p_offset: q.offset ?? 0,
        p_limit: q.limit ?? 20,
    });
    if (error) throw new Error(error.message);
    return {
        items: data?.items ?? [],
        counts: { to_review: 0, skipped: 0, understood: 0, ...data?.counts },
        locked: data?.locked ?? 0,
    };
}

export async function getMistakeFilters(supabase: SupabaseClient): Promise<MistakeFilters> {
    const { data, error } = await supabase.rpc('my_mistake_filters');
    if (error) throw new Error(error.message);
    return { subjects: data?.subjects ?? [], topics: data?.topics ?? [], tests: data?.tests ?? [] };
}

/** Wrong answers waiting in To review (the dashboard card). */
export async function getMistakesToReview(supabase: SupabaseClient): Promise<number> {
    const { data, error } = await supabase.rpc('my_mistakes_to_review');
    if (error) throw new Error(error.message);
    return Number(data ?? 0);
}

/** Null if there's no such entry (or it's locked). */
export async function getMistake(supabase: SupabaseClient, questionId: string): Promise<MistakeEntry | null> {
    const { data, error } = await supabase.rpc('my_mistake', { p_question_id: questionId });
    if (error) throw new Error(error.message);
    if (!data) return null;
    return { ...data, question: parseOptions(data.question) } as MistakeEntry;
}

export async function setMistakeReason(supabase: SupabaseClient, questionId: string, reason: MistakeReason | null): Promise<void> {
    const { error } = await supabase.rpc('set_mistake_reason', { p_question_id: questionId, p_reason: reason });
    if (error) throw new Error(error.message);
}

export async function setMistakeUnderstood(supabase: SupabaseClient, questionId: string, understood: boolean): Promise<void> {
    const { error } = await supabase.rpc('set_mistake_understood', { p_question_id: questionId, p_understood: understood });
    if (error) throw new Error(error.message);
}

export async function getMistakeReasonStats(supabase: SupabaseClient): Promise<MistakeReasonStats> {
    const { data, error } = await supabase.rpc('my_mistake_reasons');
    if (error) throw new Error(error.message);
    const zero: MistakeReasonCounts = { wrong: 0, counted: 0, unknown: 0, misread: 0, careless: 0, guessed: 0, time: 0, eliminated_correct: 0 };
    return { overall: { ...zero, ...data?.overall }, subjects: data?.subjects ?? [] };
}

// ===== CREATE TEST: COURSE › SUBJECT › TOPIC =====
// Question tags (supabase/question-topics.sql), separate from the lesson structure.

export interface PickerTopic { id: string; name: string; count: number | null }
export interface PickerSubject { id: string; name: string; topics: PickerTopic[] }
export interface PickerCourse {
    id: string;
    name: string;
    icon: string;
    color: string;
    subjects: PickerSubject[];
    /** Questions in this course with no topic; null if counts couldn't load. */
    untagged: number | null;
}

/**
 * Courses with their subjects and topics, leaving out anything with no
 * questions. The counts only cover what Create Test can draw, so paid
 * courses drop out here too (supabase/secure-questions.sql).
 */
export async function getQuestionTopicTree(supabase: SupabaseClient, signal?: AbortSignal): Promise<PickerCourse[]> {
    const [courses, subjects, topics, counts] = await Promise.all([
        supabase.from('courses').select('id, name, icon, color').order('sort_order').abortSignal(signal!),
        supabase.from('question_subjects').select('id, course_id, name').order('sort_order').order('name').abortSignal(signal!),
        supabase.from('question_topics').select('id, subject_id, name').order('sort_order').order('name').abortSignal(signal!),
        supabase.from('question_topic_counts').select('course_name, topic_id, questions').abortSignal(signal!),
    ]);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (courses.error) throw courses.error;

    // Without counts (e.g. before the migration has run) show every course whole.
    const known = !counts.error;
    const byTopic = new Map<string, number>();
    const untaggedByCourse = new Map<string, number>();
    for (const r of counts.data ?? []) {
        const map = r.topic_id ? byTopic : untaggedByCourse;
        const key = r.topic_id ?? r.course_name;
        map.set(key, (map.get(key) ?? 0) + r.questions);
    }

    return (courses.data ?? []).map(c => {
        const courseSubjects = (subjects.data ?? [])
            .filter(s => s.course_id === c.id)
            .map(s => ({
                id: s.id,
                name: s.name,
                topics: (topics.data ?? [])
                    .filter(t => t.subject_id === s.id)
                    .map(t => ({ id: t.id, name: t.name, count: known ? byTopic.get(t.id) ?? 0 : null }))
                    .filter(t => t.count !== 0),
            }))
            .filter(s => s.topics.length > 0);
        return {
            id: c.id, name: c.name, icon: c.icon, color: c.color,
            subjects: courseSubjects,
            untagged: known ? untaggedByCourse.get(c.name) ?? 0 : null,
        };
    }).filter(c => c.subjects.length > 0 || c.untagged !== 0);
}

/** What a student picked: whole courses, single topics, and courses' untagged questions. */
export interface QuestionPick {
    courses: string[];
    topicIds: string[];
    untaggedCourses: string[];
}

/**
 * A random set of questions for Create Test. `pick` null = every topic.
 * LOCOMOTIVE Original questions only come with a paid plan (the server
 * decides). `matched` counts the matches before those are left out, so the
 * caller can tell "nothing matched" from "all premium".
 */
export async function startCustomTest(supabase: SupabaseClient, opts: {
    pick: QuestionPick | null;
    difficulty: string;
    source: string;
    count: number;
}): Promise<StartedTest & { matched: number }> {
    const { data, error } = await supabase.rpc('start_custom_test', {
        p_all: opts.pick === null,
        p_courses: opts.pick?.courses ?? null,
        p_topic_ids: opts.pick?.topicIds ?? null,
        p_untagged_courses: opts.pick?.untaggedCourses ?? null,
        p_difficulty: opts.difficulty,
        p_source: opts.source,
        p_count: opts.count,
    });
    if (error) throw new Error(error.message);
    return {
        sessionId: data.session_id,
        questions: (data.questions as TestQuestion[]).map(parseOptions),
        matched: data.matched,
    };
}

/** What submitting returns: the saved score and the answers. */
export interface TestOutcome {
    resultId: string;
    correct: number;
    incorrect: number;
    unanswered: number;
    score: number;
    maxScore: number;
    /** Each marked question's answer and explanation, in the test's order. */
    key: { id: string; correct_answer: number; explanation: string }[];
    /** Course quizzes: how many questions this submit used up (now in the review list). */
    usedUpNow: number;
}

/**
 * Hands a test in: the server marks it, saves the result and returns the
 * score with the answers. Sending the same test again returns the same result.
 * answers[i] is the option picked for the i-th question (null = skipped);
 * eliminated[i] the options the student struck out on it.
 */
export async function submitTest(supabase: SupabaseClient, test: {
    sessionId: string;
    answers: (number | null)[];
    eliminated: number[][];
    name: string;
    duration: string;
    mode: 'timed' | 'untimed';
}): Promise<TestOutcome> {
    const { data, error } = await supabase.rpc('submit_test', {
        p_session_id: test.sessionId,
        p_answers: test.answers,
        p_name: test.name,
        p_duration: test.duration,
        p_mode: test.mode,
        p_eliminated: test.eliminated,
    });
    if (error) throw new Error(error.message);
    return {
        resultId: data.result_id,
        correct: data.correct,
        incorrect: data.incorrect,
        unanswered: data.unanswered,
        score: Number(data.score),
        maxScore: Number(data.max_score),
        key: data.key,
        usedUpNow: data.used_up_now ?? 0,
    };
}

// ===== TEST RESULTS =====
export async function getTestResults(supabase: SupabaseClient, userId: string, signal?: AbortSignal): Promise<TestResultRow[]> {
    const { data, error } = await supabase
        .from('test_results')
        .select('*')
        .eq('user_id', userId)
        .order('date', { ascending: false })
        .abortSignal(signal!);

    if (error) {
        throwIfAborted(error, signal);
        console.error('Error fetching test results:', error);
        return [];
    }
    return data || [];
}

export async function renameTestResult(supabase: SupabaseClient, resultId: string, name: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('test_results').update({ name: name.trim() }).eq('id', resultId);
    return { error: error ? new Error(error.message) : null };
}

/**
 * A past test rebuilt for review: its questions in the order they were taken
 * and the answer given to each (null = skipped), with the options struck
 * out on each (empty for tests from before strike-out). Questions deleted
 * from the bank since are left out.
 */
export async function getTestReview(supabase: SupabaseClient, resultId: string): Promise<{
    result: TestResultRow;
    questions: QuestionRow[];
    answers: (number | null)[];
    eliminated: number[][];
} | null> {
    const [{ data: result }, { data: rows }] = await Promise.all([
        supabase.from('test_results').select('*').eq('id', resultId).maybeSingle(),
        supabase.from('test_answers')
            .select('question_id, selected_answer, position, eliminated')
            .eq('test_result_id', resultId)
            .order('position', { nullsFirst: false })
            .order('id'),
    ]);
    if (!result || !rows) return null;

    // The full questions (with answers) of the student's own test.
    const { data: qs } = rows.length
        ? await supabase.rpc('test_review_questions', { p_result_id: resultId })
        : { data: [] };
    const byId = new Map(((qs || []) as QuestionRow[]).map(q => [q.id, parseOptions(q)]));

    const questions: QuestionRow[] = [];
    const answers: (number | null)[] = [];
    const eliminated: number[][] = [];
    for (const r of rows) {
        const q = byId.get(r.question_id);
        if (!q) continue;
        questions.push(q);
        answers.push(r.selected_answer);
        eliminated.push(r.eliminated ?? []);
    }
    return { result, questions, answers, eliminated };
}

// ===== SCHEDULE =====
export async function getScheduleEvents(supabase: SupabaseClient, userId: string, signal?: AbortSignal): Promise<ScheduleEventRow[]> {
    const { data, error } = await supabase
        .from('schedule_events')
        .select('*')
        .eq('user_id', userId)
        .order('date')
        .abortSignal(signal!);

    if (error) {
        throwIfAborted(error, signal);
        console.error('Error fetching schedule:', error);
        return [];
    }
    return data || [];
}

export async function saveScheduleEvent(supabase: SupabaseClient, event: {
    user_id: string;
    date: string;
    title: string;
    type: 'study' | 'test' | 'dayoff';
    duration: string;
}): Promise<{ id: string | null; error: Error | null }> {
    const { data, error } = await supabase
        .from('schedule_events')
        .insert(event)
        .select('id')
        .single();

    return {
        id: data?.id || null,
        error: error ? new Error(error.message) : null,
    };
}

export async function deleteScheduleEvent(supabase: SupabaseClient, eventId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase
        .from('schedule_events')
        .delete()
        .eq('id', eventId);

    return { error: error ? new Error(error.message) : null };
}

// ===== TOPIC PROGRESS =====
export async function markTopicComplete(supabase: SupabaseClient, userId: string, topicId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase
        .from('user_topic_progress')
        .upsert({
            user_id: userId,
            topic_id: topicId,
            completed: true,
            completed_at: new Date().toISOString(),
        }, { onConflict: 'user_id,topic_id' });

    return { error: error ? new Error(error.message) : null };
}

export async function markTopicIncomplete(supabase: SupabaseClient, userId: string, topicId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase
        .from('user_topic_progress')
        .delete()
        .eq('user_id', userId)
        .eq('topic_id', topicId);

    return { error: error ? new Error(error.message) : null };
}

// ===== ADMIN =====
// Courses, modules and topics are saved with insert (new) or update (existing),
// never upsert: an upsert with an id that's already taken silently took over
// that row, e.g. a new topic named like one in another course moved it here.

const UNIQUE_VIOLATION = '23505';

/** A course, created (isNew) or updated. A new course can't take an id that's in use. */
export async function adminSaveCourse(supabase: SupabaseClient, course: {
    id: string;
    name: string;
    icon: string;
    color: string;
    description: string;
    total_lessons: number;
    total_questions: number;
    sort_order: number;
}, isNew: boolean): Promise<{ error: Error | null }> {
    const id = course.id.trim();
    if (!id) return { error: new Error('Give the course an ID.') };
    if (isNew) {
        const { error } = await supabase.from('courses').insert({ ...course, id });
        if (error?.code === UNIQUE_VIOLATION) {
            return { error: new Error(`A course with the ID “${id}” already exists. Choose a different ID.`) };
        }
        return { error: error ? new Error(error.message) : null };
    }
    // An existing course keeps its id: lessons, sections and links use it.
    const fields: Partial<typeof course> = { ...course };
    delete fields.id;
    const { data, error } = await supabase.from('courses').update(fields).eq('id', id).select('id');
    if (error) return { error: new Error(error.message) };
    return { error: data?.length ? null : new Error('This course no longer exists. Reload the page.') };
}

/** The name as an id: lowercase letters, digits and dashes. */
function slugify(name: string, fallback: string): string {
    const slug = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '');
    return slug || fallback;
}

/**
 * Inserts a new module or topic with an id made from its name, numbered
 * (name-2, name-3…) when that id is taken anywhere, in any course.
 */
async function insertWithNewId(
    supabase: SupabaseClient, table: 'modules' | 'topics', row: Record<string, unknown> & { name: string },
): Promise<{ id: string | null; error: Error | null }> {
    const base = slugify(row.name, table === 'modules' ? 'module' : 'topic');
    const { data, error } = await supabase.from(table).select('id').like('id', `${base}%`);
    if (error) return { id: null, error: new Error(error.message) };
    const taken = new Set((data ?? []).map((r: { id: string }) => r.id));
    for (let n = 1; n <= 1000; n++) {
        const id = n === 1 ? base : `${base}-${n}`;
        if (taken.has(id)) continue;
        const { error: insertError } = await supabase.from(table).insert({ ...row, id });
        if (!insertError) return { id, error: null };
        if (insertError.code !== UNIQUE_VIOLATION) return { id: null, error: new Error(insertError.message) };
        taken.add(id); // taken a moment ago; try the next number
    }
    return { id: null, error: new Error('Couldn’t find a free ID for this name. Try a different name.') };
}

/** Updates an existing row by id; an error if it no longer exists. */
async function updateById(supabase: SupabaseClient, table: 'modules' | 'topics', id: string, fields: Record<string, unknown>, what: string) {
    const { data, error } = await supabase.from(table).update(fields).eq('id', id).select('id');
    if (error) return { error: new Error(error.message) };
    return { error: data?.length ? null : new Error(`This ${what} no longer exists. Reload the page.`) };
}

export async function adminDeleteCourse(supabase: SupabaseClient, courseId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('courses').delete().eq('id', courseId);
    return { error: error ? new Error(error.message) : null };
}

/** A module: created with a new id when it has none, otherwise updated. */
export async function adminSaveModule(supabase: SupabaseClient, module: {
    id?: string;
    course_id: string;
    name: string;
    sort_order: number;
}): Promise<{ error: Error | null }> {
    const { id, ...fields } = module;
    if (id) return updateById(supabase, 'modules', id, { name: fields.name, sort_order: fields.sort_order }, 'module');
    return insertWithNewId(supabase, 'modules', fields);
}

export async function adminDeleteModule(supabase: SupabaseClient, moduleId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('modules').delete().eq('id', moduleId);
    return { error: error ? new Error(error.message) : null };
}

/**
 * A topic: created with a new id when it has none, otherwise updated. Its
 * question count is kept by the database, so saving never changes it.
 */
export async function adminSaveTopic(supabase: SupabaseClient, topic: {
    id?: string;
    module_id: string;
    name: string;
    lesson_type: 'video' | 'pdf' | 'quiz';
    sort_order: number;
    allow_download: boolean;
    /** Null = no description. */
    description: string | null;
    /** One of the course's subjects (question_subjects.id); null = none. */
    subject_id: string | null;
}): Promise<{ error: Error | null }> {
    const { id, ...fields } = topic;
    if (id) return updateById(supabase, 'topics', id, fields, 'topic');
    return insertWithNewId(supabase, 'topics', { ...fields, question_count: 0 });
}

/**
 * Saves a drag-and-drop reorder: each row's new sort order (and, for a topic
 * dragged to another subject, its subject). Pass only the rows that changed.
 */
export async function adminSaveOrder(
    supabase: SupabaseClient,
    table: 'courses' | 'modules' | 'topics' | 'question_subjects' | 'question_topics',
    rows: { id: string; sort_order: number; subject_id?: string | null }[],
): Promise<{ error: Error | null }> {
    const results = await Promise.all(rows.map(({ id, ...fields }) => supabase.from(table).update(fields).eq('id', id)));
    const failed = results.find(r => r.error)?.error;
    return { error: failed ? new Error(failed.message) : null };
}

export async function adminDeleteTopic(supabase: SupabaseClient, topicId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('topics').delete().eq('id', topicId);
    return { error: error ? new Error(error.message) : null };
}

export async function adminSaveQuestion(supabase: SupabaseClient, question: {
    id: string;
    subject: string;
    topic: string;
    difficulty: string;
    stem: string;
    options: string[];
    correct_answer: number;
    explanation: string;
    source: string;
    year: number | null;
    image_url?: string | null;
    lesson_id?: string | null;
    topic_id?: string | null;
}): Promise<{ error: Error | null }> {
    const dbQ = { ...question, options: JSON.stringify(question.options) };
    const { error } = await supabase.from('questions').upsert(dbQ, { onConflict: 'id' });
    return { error: error ? new Error(error.message) : null };
}

export async function adminDeleteQuestion(supabase: SupabaseClient, questionId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('questions').delete().eq('id', questionId);
    return { error: error ? new Error(error.message) : null };
}

// Bulk-insert questions (e.g. from a JSON import). Upserts by id so a re-run
// with the same ids updates rather than duplicates.
export async function adminBulkImportQuestions(
    supabase: SupabaseClient,
    questions: {
        id: string;
        subject: string;
        topic: string;
        difficulty: string;
        stem: string;
        options: string[];
        correct_answer: number;
        explanation: string;
        source: string;
        year: number | null;
        image_url?: string | null;
        lesson_id?: string | null;
        topic_id?: string | null;
    }[]
): Promise<{ imported: number; error: Error | null }> {
    if (questions.length === 0) return { imported: 0, error: null };
    const rows = questions.map(q => ({ ...q, options: JSON.stringify(q.options) }));
    const { error } = await supabase.from('questions').upsert(rows, { onConflict: 'id' });
    return { imported: error ? 0 : questions.length, error: error ? new Error(error.message) : null };
}

/** Ids in groups of 100, so the list (sent in the URL) stays a safe length. */
function chunks<T>(items: T[], size = 100): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

/**
 * Move questions into a quiz (or back to the course bank with lessonId null).
 * Questions coming from another course lose their topic, which belongs to
 * that other course.
 */
export async function adminMoveQuestions(
    supabase: SupabaseClient,
    questionIds: string[],
    target: { subject: string; lessonId: string | null },
): Promise<{ error: Error | null }> {
    for (const ids of chunks(questionIds)) {
        const fromOther = await supabase.from('questions')
            .update({ subject: target.subject, lesson_id: target.lessonId, topic_id: null })
            .in('id', ids).neq('subject', target.subject);
        if (fromOther.error) return { error: new Error(fromOther.error.message) };
        const sameCourse = await supabase.from('questions')
            .update({ lesson_id: target.lessonId })
            .in('id', ids).eq('subject', target.subject);
        if (sameCourse.error) return { error: new Error(sameCourse.error.message) };
    }
    return { error: null };
}

/** Permanently delete questions (and students' saved answers to them). */
export async function adminDeleteQuestions(supabase: SupabaseClient, questionIds: string[]): Promise<{ error: Error | null }> {
    for (const ids of chunks(questionIds)) {
        const { error } = await supabase.from('questions').delete().in('id', ids);
        if (error) return { error: new Error(error.message) };
    }
    return { error: null };
}

// ===== ADMIN: QUESTION SUBJECTS & TOPICS (supabase/question-topics.sql) =====
export interface QuestionSubjectRow { id: string; course_id: string; name: string; sort_order: number }
export interface QuestionTopicRow { id: string; subject_id: string; name: string; sort_order: number }

/** Every subject and topic, including empty ones. Empty lists if the tables aren't there yet. */
export async function getQuestionTaxonomy(supabase: SupabaseClient, signal?: AbortSignal): Promise<{ subjects: QuestionSubjectRow[]; topics: QuestionTopicRow[] }> {
    const [s, t] = await Promise.all([
        supabase.from('question_subjects').select('id, course_id, name, sort_order').order('sort_order').order('name').abortSignal(signal!),
        supabase.from('question_topics').select('id, subject_id, name, sort_order').order('sort_order').order('name').abortSignal(signal!),
    ]);
    if (s.error) throwIfAborted(s.error, signal);
    if (t.error) throwIfAborted(t.error, signal);
    if (s.error || t.error) console.error('Error fetching subjects and topics:', s.error ?? t.error);
    return { subjects: s.data ?? [], topics: t.data ?? [] };
}

function nameError(error: { code?: string; message: string }, what: string): Error {
    return new Error(error.code === '23505' ? `There's already a ${what} with that name.` : error.message);
}

/** One past the highest sort order, so a new subject or topic goes last. */
const nextSortOrder = (rows: { sort_order: number }[] | null) => Math.max(0, ...(rows ?? []).map(r => r.sort_order)) + 1;

/** Add a subject to a course (last in its order), or rename one (with id). */
export async function adminSaveQuestionSubject(supabase: SupabaseClient, subject: { id?: string; course_id: string; name: string }): Promise<{ error: Error | null }> {
    const name = subject.name.trim();
    if (subject.id) {
        const { error } = await supabase.from('question_subjects').update({ name }).eq('id', subject.id);
        return { error: error ? nameError(error, 'subject in this course') : null };
    }
    const existing = await supabase.from('question_subjects').select('sort_order').eq('course_id', subject.course_id);
    if (existing.error) return { error: new Error(existing.error.message) };
    const { error } = await supabase.from('question_subjects')
        .insert({ course_id: subject.course_id, name, sort_order: nextSortOrder(existing.data) });
    return { error: error ? nameError(error, 'subject in this course') : null };
}

/** Deletes the subject and its topics; their questions stay, untagged. */
export async function adminDeleteQuestionSubject(supabase: SupabaseClient, id: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('question_subjects').delete().eq('id', id);
    return { error: error ? new Error(error.message) : null };
}

/** Add a topic to a subject (last in its order), or rename one (with id). */
export async function adminSaveQuestionTopic(supabase: SupabaseClient, topic: { id?: string; subject_id: string; name: string }): Promise<{ error: Error | null }> {
    const name = topic.name.trim();
    let error;
    if (topic.id) {
        ({ error } = await supabase.from('question_topics').update({ name }).eq('id', topic.id));
    } else {
        const existing = await supabase.from('question_topics').select('sort_order').eq('subject_id', topic.subject_id);
        if (existing.error) return { error: new Error(existing.error.message) };
        ({ error } = await supabase.from('question_topics')
            .insert({ subject_id: topic.subject_id, name, sort_order: nextSortOrder(existing.data) }));
    }
    if (error) return { error: nameError(error, 'topic in this subject') };
    // Keep the questions' topic text (shown in analytics) in step with a rename.
    if (topic.id) {
        const sync = await supabase.from('questions').update({ topic: name }).eq('topic_id', topic.id);
        if (sync.error) return { error: new Error(sync.error.message) };
    }
    return { error: null };
}

/** Deletes the topic; its questions stay, untagged. */
export async function adminDeleteQuestionTopic(supabase: SupabaseClient, id: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('question_topics').delete().eq('id', id);
    return { error: error ? new Error(error.message) : null };
}

/** How subject and topic names are compared: ignoring case and extra spaces. */
export const taxonomyKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
/** One key for a Subject › Topic pair. */
export const subjectTopicKey = (subject: string, topic: string) => `${taxonomyKey(subject)}\u0000${taxonomyKey(topic)}`;

/**
 * For a question import: makes sure each Subject › Topic exists in the
 * course, adding the missing ones (an existing name in different case is
 * reused, not duplicated), and returns each pair's topic by subjectTopicKey.
 */
export async function adminEnsureQuestionTopics(
    supabase: SupabaseClient,
    courseId: string,
    pairs: { subject: string; topic: string }[],
): Promise<{ topics: Map<string, { id: string; name: string }>; addedSubjects: number; addedTopics: number; error: Error | null }> {
    const topics = new Map<string, { id: string; name: string }>();
    const fail = (message: string) => ({ topics, addedSubjects: 0, addedTopics: 0, error: new Error(message) });
    if (pairs.length === 0) return { topics, addedSubjects: 0, addedTopics: 0, error: null };

    // Subjects: find each one in the course, adding the ones that are missing.
    const loadSubjects = () => supabase.from('question_subjects').select('id, name, sort_order').eq('course_id', courseId);
    let subj = await loadSubjects();
    if (subj.error) return fail(subj.error.message);
    const missingSubjects = [...new Map(pairs
        .filter(p => !subj.data!.some(s => taxonomyKey(s.name) === taxonomyKey(p.subject)))
        .map(p => [taxonomyKey(p.subject), p.subject.trim().replace(/\s+/g, ' ')])).values()];
    if (missingSubjects.length) {
        // New ones go last, in the order the import names them.
        const first = nextSortOrder(subj.data);
        const add = await supabase.from('question_subjects')
            .upsert(missingSubjects.map((name, i) => ({ course_id: courseId, name, sort_order: first + i })), { onConflict: 'course_id,name', ignoreDuplicates: true });
        if (add.error) return fail(add.error.message);
        subj = await loadSubjects();
        if (subj.error) return fail(subj.error.message);
    }
    const subjectId = new Map(subj.data!.map(s => [taxonomyKey(s.name), s.id]));

    // Topics: the same, within each subject.
    const subjectIds = [...new Set(pairs.map(p => subjectId.get(taxonomyKey(p.subject))).filter((id): id is string => !!id))];
    const loadTopics = () => supabase.from('question_topics').select('id, subject_id, name, sort_order').in('subject_id', subjectIds);
    let top = await loadTopics();
    if (top.error) return fail(top.error.message);
    const find = (p: { subject: string; topic: string }) => {
        const sid = subjectId.get(taxonomyKey(p.subject));
        return top.data!.find(t => t.subject_id === sid && taxonomyKey(t.name) === taxonomyKey(p.topic));
    };
    const missingTopics = [...new Map(pairs.filter(p => !find(p)).map(p => [subjectTopicKey(p.subject, p.topic), {
        subject_id: subjectId.get(taxonomyKey(p.subject))!,
        name: p.topic.trim().replace(/\s+/g, ' '),
    }])).values()];
    if (missingTopics.some(t => !t.subject_id)) return fail('Couldn’t add a subject for these questions.');
    if (missingTopics.length) {
        // New ones go last in their subject, in the order the import names them.
        const next = new Map<string, number>();
        const rows = missingTopics.map(t => {
            const n = next.get(t.subject_id) ?? nextSortOrder(top.data!.filter(x => x.subject_id === t.subject_id));
            next.set(t.subject_id, n + 1);
            return { ...t, sort_order: n };
        });
        const add = await supabase.from('question_topics').upsert(rows, { onConflict: 'subject_id,name', ignoreDuplicates: true });
        if (add.error) return fail(add.error.message);
        top = await loadTopics();
        if (top.error) return fail(top.error.message);
    }

    for (const p of pairs) {
        const t = find(p);
        if (!t) return fail(`Couldn’t add the topic “${p.subject} › ${p.topic}”.`);
        topics.set(subjectTopicKey(p.subject, p.topic), { id: t.id, name: t.name });
    }
    return { topics, addedSubjects: missingSubjects.length, addedTopics: missingTopics.length, error: null };
}

/**
 * Put questions in a topic, or take them out of theirs (target null). A topic
 * belongs to one course, so questions from another course move to that
 * course too, leaving their old course's quiz.
 */
export async function adminSetQuestionsTopic(
    supabase: SupabaseClient,
    questionIds: string[],
    target: { topicId: string; topicName: string; courseName: string } | null,
): Promise<{ error: Error | null }> {
    for (const ids of chunks(questionIds)) {
        if (!target) {
            const { error } = await supabase.from('questions').update({ topic_id: null }).in('id', ids);
            if (error) return { error: new Error(error.message) };
            continue;
        }
        const tag = { topic_id: target.topicId, topic: target.topicName };
        const fromOther = await supabase.from('questions')
            .update({ ...tag, subject: target.courseName, lesson_id: null })
            .in('id', ids).neq('subject', target.courseName);
        if (fromOther.error) return { error: new Error(fromOther.error.message) };
        const sameCourse = await supabase.from('questions').update(tag).in('id', ids).eq('subject', target.courseName);
        if (sameCourse.error) return { error: new Error(sameCourse.error.message) };
    }
    return { error: null };
}

// ===== FILE UPLOADS =====

export async function adminUploadCourseContent(supabase: SupabaseClient, file: File, courseId: string): Promise<{ url: string | null; error: Error | null }> {
    // Named after the file, so the file library shows the name people know.
    const path = uploadPath(courseId, file.name);
    const { error } = await supabase.storage.from(COURSE_CONTENT_BUCKET).upload(path, file);
    if (error) return { url: null, error: new Error(error.message) };
    const { data } = supabase.storage.from(COURSE_CONTENT_BUCKET).getPublicUrl(path);
    return { url: data.publicUrl, error: null };
}

export async function adminUploadQuestionImage(supabase: SupabaseClient, file: File, questionId: string): Promise<{ url: string | null; error: Error | null }> {
    const ext = file.name.split('.').pop();
    const path = `${questionId}-${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from('question-images').upload(path, file, { upsert: true });
    if (error) return { url: null, error: new Error(error.message) };
    const { data } = supabase.storage.from('question-images').getPublicUrl(path);
    return { url: data.publicUrl, error: null };
}

export async function adminUpdateTopicContent(supabase: SupabaseClient, topicId: string, contentUrl: string | null, contentType: string | null): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('topics').update({ content_url: contentUrl, content_type: contentType }).eq('id', topicId);
    return { error: error ? new Error(error.message) : null };
}

export async function getAllQuestions(supabase: SupabaseClient, signal?: AbortSignal): Promise<QuestionRow[]> {
    // The API returns at most 1000 rows per request, so page through them all.
    const PAGE = 1000;
    const data: QuestionRow[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data: page, error } = await supabase.from('questions').select('*')
            .order('subject').order('topic').order('id')
            .range(from, from + PAGE - 1)
            .abortSignal(signal!);
        if (error) {
            throwIfAborted(error, signal);
            console.error('Error fetching all questions:', error);
            return [];
        }
        data.push(...page);
        if (page.length < PAGE) break;
    }
    return data.map(q => ({
        ...q,
        options: typeof q.options === 'string' ? JSON.parse(q.options) : q.options,
    }));
}

// ===== PAYMENT TYPES =====
export interface CourseSection {
    id: string;
    course_id: string;
    name: string;
    section_number: number;
    price: number;
    currency: string;
    sort_order: number;
    includes_memotive?: boolean;
    includes_notive?: boolean;
    // Joined
    unlocked?: boolean;
    moduleIds?: string[];
}

export interface PaymentRow {
    id: string;
    user_id: string;
    section_id: string;
    amount: number;
    currency: string;
    status: 'pending' | 'paid' | 'failed' | 'refunded';
    paypal_order_id: string | null;
    paypal_subscription_id: string | null;
    coupon_id: string | null;
    discount_amount: number;
    notes: string | null;
    created_at: string;
    paid_at: string | null;
    // Joined
    student_email?: string;
    student_name?: string;
    section_name?: string;
    course_name?: string;
}

export interface CouponRow {
    id: string;
    code: string;
    type: 'percentage' | 'fixed';
    value: number;
    max_uses: number | null;
    uses_count: number;
    expires_at: string | null;
    is_active: boolean;
}

export interface StudentAccessRow {
    id: string;
    user_id: string;
    section_id: string;
    /** active = paid, free_grant = given by an admin, refunded = its payment was refunded, revoked = taken away by an admin. */
    status: 'active' | 'free_grant' | 'refunded' | 'revoked';
    granted_by_admin: boolean;
    notes: string | null;
    granted_at: string;
    // Joined
    student_email?: string;
    student_name?: string;
    section_name?: string;
    course_name?: string;
}

// ===== SECTIONS =====
export async function getCourseSections(supabase: SupabaseClient, courseId: string, userId?: string, signal?: AbortSignal): Promise<CourseSection[]> {
    const [{ data: sections }, { data: access }] = await Promise.all([
        supabase
            .from('course_sections')
            .select('*, section_module_map(module_id)')
            .eq('course_id', courseId)
            .order('sort_order')
            .abortSignal(signal!),
        userId
            ? supabase
                .from('student_section_access')
                .select('section_id')
                .eq('user_id', userId)
                .in('status', ['active', 'free_grant'])
                .abortSignal(signal!)
            : Promise.resolve({ data: null as { section_id: string }[] | null }),
    ]);

    if (!sections) return [];

    const unlockedSectionIds = new Set<string>((access || []).map(a => a.section_id));

    return sections.map(s => ({
        id: s.id,
        course_id: s.course_id,
        name: s.name,
        section_number: s.section_number,
        price: s.price,
        currency: s.currency,
        sort_order: s.sort_order,
        includes_memotive: !!s.includes_memotive,
        includes_notive: !!s.includes_notive,
        unlocked: userId ? unlockedSectionIds.has(s.id) : false,
        moduleIds: (s.section_module_map || []).map((m: { module_id: string }) => m.module_id),
    }));
}

export async function adminSaveSection(supabase: SupabaseClient, section: {
    id?: string;
    course_id: string;
    name: string;
    section_number: number;
    price: number;
    currency: string;
    sort_order: number;
    includes_memotive: boolean;
    includes_notive: boolean;
}): Promise<{ id: string | null; error: Error | null }> {
    const payload = section.id ? section : { ...section };
    if (!section.id) delete (payload as Partial<typeof section>).id;
    const { data, error } = await supabase
        .from('course_sections')
        .upsert(payload, { onConflict: section.id ? 'id' : undefined })
        .select('id')
        .single();
    return { id: data?.id ?? null, error: error ? new Error(error.message) : null };
}

export async function adminDeleteSection(supabase: SupabaseClient, sectionId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('course_sections').delete().eq('id', sectionId);
    return { error: error ? new Error(error.message) : null };
}

export async function adminAssignModulesToSection(supabase: SupabaseClient, sectionId: string, moduleIds: string[]): Promise<{ error: Error | null }> {
    // Delete existing mappings then re-insert
    await supabase.from('section_module_map').delete().eq('section_id', sectionId);
    if (moduleIds.length === 0) return { error: null };
    const rows = moduleIds.map(mid => ({ section_id: sectionId, module_id: mid }));
    const { error } = await supabase.from('section_module_map').insert(rows);
    return { error: error ? new Error(error.message) : null };
}

/** Is the course on sale? A course without the column yet (SQL not run) is. */
export const courseOnSale = (course: { on_sale?: boolean | null } | null | undefined) => course?.on_sale !== false;

export async function adminSetCourseOnSale(supabase: SupabaseClient, courseId: string, onSale: boolean): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('courses').update({ on_sale: onSale }).eq('id', courseId);
    return { error: error ? new Error(error.message) : null };
}

export async function adminUpdateCoursePaymentSettings(supabase: SupabaseClient, courseId: string, settings: {
    expiry_date?: string | null;
    is_installment?: boolean;
}): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('courses').update(settings).eq('id', courseId);
    return { error: error ? new Error(error.message) : null };
}

// ===== STUDENT ACCESS (admin) =====
export async function adminGetAllStudentAccess(supabase: SupabaseClient, signal?: AbortSignal): Promise<StudentAccessRow[]> {
    const { data, error } = await supabase
        .from('student_section_access')
        .select(`
            *,
            course_sections!inner(name, courses!inner(name))
        `)
        .order('granted_at', { ascending: false })
        .abortSignal(signal!);

    if (error) {
        throwIfAborted(error, signal);
        console.error(error);
        return [];
    }

    // Show who each row is for, not just their user id.
    const people = await adminGetProfileLabels(supabase, (data || []).map(r => r.user_id), signal);
    return (data || []).map(row => ({
        ...row,
        student_email: people.get(row.user_id)?.email ?? undefined,
        student_name: people.get(row.user_id)?.name ?? undefined,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        section_name: (row as any).course_sections?.name,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        course_name: (row as any).course_sections?.courses?.name,
    }));
}

export async function adminGrantAccess(supabase: SupabaseClient, userId: string, sectionId: string, notes?: string): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('student_section_access').upsert({
        user_id: userId,
        section_id: sectionId,
        status: 'free_grant',
        granted_by_admin: true,
        notes: notes || null,
    }, { onConflict: 'user_id,section_id' });
    return { error: error ? new Error(error.message) : null };
}

export async function adminRevokeAccess(supabase: SupabaseClient, userId: string, sectionId: string): Promise<{ error: Error | null }> {
    // "revoked", not "refunded": no money moves (needs supabase/access-revoked.sql).
    const { error } = await supabase.from('student_section_access')
        .update({ status: 'revoked' })
        .eq('user_id', userId)
        .eq('section_id', sectionId);
    return { error: error ? new Error(error.message) : null };
}

// ===== PAYMENTS (finance) =====
export async function adminGetAllPayments(supabase: SupabaseClient, signal?: AbortSignal): Promise<PaymentRow[]> {
    const { data, error } = await supabase
        .from('payments')
        .select(`*, course_sections(name, courses(name))`)
        .order('created_at', { ascending: false })
        .abortSignal(signal!);

    if (error) {
        throwIfAborted(error, signal);
        // Throw rather than return none, so a failed reload keeps the payments
        // already on screen instead of showing €0.
        throw new Error(error.message);
    }
    // Show who paid, not just their user id.
    const people = await adminGetProfileLabels(supabase, (data || []).map(r => r.user_id), signal);
    return (data || []).map(row => ({
        ...row,
        student_email: people.get(row.user_id)?.email ?? undefined,
        student_name: people.get(row.user_id)?.name ?? undefined,
        ...paymentLabels(row),
    }));
}

export async function createPaymentRecord(supabase: SupabaseClient, payment: {
    user_id: string;
    section_id: string;
    amount: number;
    currency: string;
    paypal_order_id: string;
    coupon_id?: string | null;
    discount_amount?: number;
}): Promise<{ id: string | null; error: Error | null }> {
    const { data, error } = await supabase.from('payments').insert({
        ...payment,
        status: 'pending',
    }).select('id').single();
    return { id: data?.id ?? null, error: error ? new Error(error.message) : null };
}

export async function updatePaymentStatus(supabase: SupabaseClient, paymentId: string, status: 'paid' | 'failed' | 'refunded', sectionId?: string, userId?: string): Promise<{ error: Error | null }> {
    const updates: Record<string, unknown> = { status };
    if (status === 'paid') updates.paid_at = new Date().toISOString();
    if (status === 'refunded') updates.refunded_at = new Date().toISOString();

    const { error } = await supabase.from('payments').update(updates).eq('id', paymentId);
    if (error) return { error: new Error(error.message) };

    // If paid: grant access
    if (status === 'paid' && sectionId && userId) {
        await supabase.from('student_section_access').upsert({
            user_id: userId,
            section_id: sectionId,
            payment_id: paymentId,
            status: 'active',
            granted_by_admin: false,
        }, { onConflict: 'user_id,section_id' });
    }
    // If refunded: revoke access
    if (status === 'refunded' && sectionId && userId) {
        await supabase.from('student_section_access')
            .update({ status: 'refunded' })
            .eq('user_id', userId)
            .eq('section_id', sectionId);
    }
    return { error: null };
}

// ===== COUPONS =====
export async function adminGetCoupons(supabase: SupabaseClient, signal?: AbortSignal): Promise<CouponRow[]> {
    const { data, error } = await supabase.from('coupons').select('*').order('created_at', { ascending: false }).abortSignal(signal!);
    if (error) {
        throwIfAborted(error, signal);
        console.error(error);
        return [];
    }
    return data || [];
}

export async function adminSaveCoupon(supabase: SupabaseClient, coupon: Omit<CouponRow, 'id' | 'uses_count'>): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('coupons').insert({ ...coupon, uses_count: 0 });
    return { error: error ? new Error(error.message) : null };
}

export async function adminToggleCoupon(supabase: SupabaseClient, couponId: string, isActive: boolean): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('coupons').update({ is_active: isActive }).eq('id', couponId);
    return { error: error ? new Error(error.message) : null };
}

export async function validateCoupon(supabase: SupabaseClient, code: string, price: number, signal?: AbortSignal): Promise<{ valid: boolean; discount: number; coupon: CouponRow | null; message: string }> {
    const { data, error } = await supabase
        .from('coupons')
        .select('*')
        .eq('code', code.toUpperCase())
        .eq('is_active', true)
        .abortSignal(signal!)
        .single();

    if (error || !data) return { valid: false, discount: 0, coupon: null, message: 'Invalid coupon code' };

    const coupon = data as CouponRow;

    // Check expiry
    if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) {
        return { valid: false, discount: 0, coupon: null, message: 'Coupon has expired' };
    }
    // Check max uses
    if (coupon.max_uses !== null && coupon.uses_count >= coupon.max_uses) {
        return { valid: false, discount: 0, coupon: null, message: 'Coupon usage limit reached' };
    }

    const discount = coupon.type === 'percentage'
        ? Math.min(price * (coupon.value / 100), price)
        : Math.min(coupon.value, price);

    return { valid: true, discount: Math.round(discount * 100) / 100, coupon, message: `${coupon.type === 'percentage' ? coupon.value + '%' : '€' + coupon.value} discount applied!` };
}

// ===== ADMIN ANALYTICS =====

export interface PlatformStats {
    totalStudents: number;
    activeStudents: number; // tested in last 7 days
    totalTests: number;
    avgScore: number;
    avgCorrectRate: number;
    totalTopicsCompleted: number;
}

export interface SubjectPerformance {
    subject: string;
    totalAttempts: number;
    avgScore: number;
    avgCorrectRate: number;
    totalTests: number;
}

export interface QuestionAnalytics {
    id: string;
    subject: string;
    topic: string;
    difficulty: string;
    stem: string;
    totalAttempts: number;
    correctCount: number;
    successRate: number; // 0-100
}

export interface StudentSummary {
    userId: string;
    email: string;
    firstName: string;
    lastName: string;
    totalTests: number;
    avgScore: number;
    avgCorrectRate: number;
    lastTestDate: string | null;
    studyStreak: number;
}

export async function adminGetPlatformStats(supabase: SupabaseClient, signal?: AbortSignal): Promise<PlatformStats> {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [profilesRes, tests, recentTests, progressRes] = await Promise.all([
        supabase.from('profiles').select('id', { count: 'exact', head: true }).abortSignal(signal!),
        allRows((from, to) => supabase.from('test_results').select('score, max_score, correct, total_questions')
            .order('id').range(from, to).abortSignal(signal!), signal),
        allRows((from, to) => supabase.from('test_results').select('user_id').gte('created_at', sevenDaysAgo)
            .order('id').range(from, to).abortSignal(signal!), signal),
        supabase.from('user_topic_progress').select('id', { count: 'exact', head: true }).eq('completed', true).abortSignal(signal!),
    ]);

    const activeSet = new Set(recentTests.map(r => r.user_id));

    const avgScore = tests.length > 0
        ? tests.reduce((sum, t) => sum + (t.max_score > 0 ? (t.score / t.max_score) * 100 : 0), 0) / tests.length
        : 0;

    const avgCorrectRate = tests.length > 0
        ? tests.reduce((sum, t) => sum + (t.total_questions > 0 ? (t.correct / t.total_questions) * 100 : 0), 0) / tests.length
        : 0;

    return {
        totalStudents: profilesRes.count ?? 0,
        activeStudents: activeSet.size,
        totalTests: tests.length,
        avgScore: Math.round(avgScore * 10) / 10,
        avgCorrectRate: Math.round(avgCorrectRate * 10) / 10,
        totalTopicsCompleted: progressRes.count ?? 0,
    };
}

export async function adminGetSubjectPerformance(supabase: SupabaseClient, signal?: AbortSignal): Promise<SubjectPerformance[]> {
    const data = await allRows((from, to) => supabase
        .from('test_results')
        .select('subjects, score, max_score, correct, total_questions')
        .order('id').range(from, to)
        .abortSignal(signal!), signal);

    if (data.length === 0) return [];

    const subjectMap: Record<string, { scores: number[]; correctRates: number[]; count: number }> = {};

    for (const test of data) {
        const subjects: string[] = Array.isArray(test.subjects) ? test.subjects : [];
        const scoreRate = test.max_score > 0 ? (test.score / test.max_score) * 100 : 0;
        const correctRate = test.total_questions > 0 ? (test.correct / test.total_questions) * 100 : 0;
        for (const subject of subjects) {
            if (!subjectMap[subject]) subjectMap[subject] = { scores: [], correctRates: [], count: 0 };
            subjectMap[subject].scores.push(scoreRate);
            subjectMap[subject].correctRates.push(correctRate);
            subjectMap[subject].count++;
        }
    }

    return Object.entries(subjectMap).map(([subject, { scores, correctRates, count }]) => ({
        subject,
        totalAttempts: count,
        totalTests: count,
        avgScore: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10,
        avgCorrectRate: Math.round((correctRates.reduce((a, b) => a + b, 0) / correctRates.length) * 10) / 10,
    })).sort((a, b) => b.totalAttempts - a.totalAttempts);
}

export async function adminGetQuestionAnalytics(supabase: SupabaseClient, limit = 30, sortBy: 'hardest' | 'easiest' | 'mostAttempted' = 'hardest', signal?: AbortSignal): Promise<QuestionAnalytics[]> {
    // Every test answer with its question (there are more than the API sends at once).
    const data = await allRows((from, to) => supabase
        .from('test_answers')
        .select('question_id, is_correct, questions!inner(id, subject, topic, difficulty, stem)')
        .order('id').range(from, to)
        .abortSignal(signal!), signal);

    if (data.length === 0) return [];

    // Aggregate per question
    const qMap: Record<string, { correct: number; total: number; meta: { subject: string; topic: string; difficulty: string; stem: string } }> = {};

    for (const row of data) {
        const q = row as unknown as { question_id: string; is_correct: boolean; questions: { id: string; subject: string; topic: string; difficulty: string; stem: string } };
        const id = q.question_id;
        if (!qMap[id]) qMap[id] = { correct: 0, total: 0, meta: q.questions };
        qMap[id].total++;
        if (q.is_correct) qMap[id].correct++;
    }

    let results: QuestionAnalytics[] = Object.entries(qMap).map(([id, { correct, total, meta }]) => ({
        id,
        subject: meta.subject,
        topic: meta.topic,
        difficulty: meta.difficulty,
        stem: meta.stem,
        totalAttempts: total,
        correctCount: correct,
        successRate: Math.round((correct / total) * 1000) / 10,
    }));

    if (sortBy === 'hardest') results = results.sort((a, b) => a.successRate - b.successRate);
    else if (sortBy === 'easiest') results = results.sort((a, b) => b.successRate - a.successRate);
    else results = results.sort((a, b) => b.totalAttempts - a.totalAttempts);

    return results.slice(0, limit);
}

export async function adminGetStudentRoster(supabase: SupabaseClient, signal?: AbortSignal): Promise<StudentSummary[]> {
    const [profiles, tests] = await Promise.all([
        allRows((from, to) => supabase
            .from('profiles')
            .select('id, email, first_name, last_name, study_streak')
            .order('created_at', { ascending: false }).order('id')
            .range(from, to)
            .abortSignal(signal!), signal),
        allRows((from, to) => supabase
            .from('test_results')
            .select('user_id, score, max_score, correct, total_questions, created_at')
            .order('created_at', { ascending: false }).order('id')
            .range(from, to)
            .abortSignal(signal!), signal),
    ]);

    if (profiles.length === 0) return [];

    const testsByUser: Record<string, typeof tests> = {};
    for (const t of (tests || [])) {
        if (!testsByUser[t.user_id]) testsByUser[t.user_id] = [];
        testsByUser[t.user_id]!.push(t);
    }

    return profiles.map(p => {
        const userTests = testsByUser[p.id] || [];
        const avgScore = userTests.length > 0
            ? userTests.reduce((sum, t) => sum + (t.max_score > 0 ? (t.score / t.max_score) * 100 : 0), 0) / userTests.length
            : 0;
        const avgCorrectRate = userTests.length > 0
            ? userTests.reduce((sum, t) => sum + (t.total_questions > 0 ? (t.correct / t.total_questions) * 100 : 0), 0) / userTests.length
            : 0;
        return {
            userId: p.id,
            email: p.email || '',
            firstName: p.first_name || '',
            lastName: p.last_name || '',
            totalTests: userTests.length,
            avgScore: Math.round(avgScore * 10) / 10,
            avgCorrectRate: Math.round(avgCorrectRate * 10) / 10,
            lastTestDate: userTests[0]?.created_at || null,
            studyStreak: p.study_streak || 0,
        };
    }).sort((a, b) => b.totalTests - a.totalTests);
}

// ===== STUDENT ORDER HISTORY =====
export interface StudentPaymentRow {
    id: string;
    amount: number;
    currency: string;
    status: 'pending' | 'paid' | 'failed' | 'refunded';
    discount_amount: number;
    paypal_order_id: string | null;
    created_at: string;
    paid_at: string | null;
    section_name?: string;
    course_name?: string;
}

export async function getStudentPayments(supabase: SupabaseClient, userId: string, signal?: AbortSignal): Promise<StudentPaymentRow[]> {
    const { data, error } = await supabase
        .from('payments')
        .select(`*, course_sections(name, course_id, courses(name))`)
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .abortSignal(signal!);

    if (error) {
        throwIfAborted(error, signal);
        console.error('Error fetching student payments:', error);
        return [];
    }

    return (data || []).map(row => ({
        id: row.id,
        amount: row.amount,
        currency: row.currency,
        status: row.status,
        discount_amount: row.discount_amount || 0,
        paypal_order_id: row.paypal_order_id,
        created_at: row.created_at,
        paid_at: row.paid_at,
        ...paymentLabels(row),
    }));
}

export interface AdminSubscriptionRow extends SubscriptionRow {
    user_id: string;
    student_email?: string;
    student_name?: string;
}

/** Every monthly plan, newest first, with who it belongs to. */
export async function adminGetSubscriptions(supabase: SupabaseClient, signal?: AbortSignal): Promise<AdminSubscriptionRow[]> {
    const { data, error } = await supabase
        .from('subscriptions')
        .select('id, user_id, plan, price, paypal_subscription_id, status, paid_through, cancelled_at, created_at')
        .order('created_at', { ascending: false })
        .abortSignal(signal!);
    if (error) {
        throwIfAborted(error, signal);
        throw new Error(error.message);
    }
    const people = await adminGetProfileLabels(supabase, (data || []).map(r => r.user_id), signal);
    return (data || []).map(row => ({
        ...(row as AdminSubscriptionRow),
        student_email: people.get(row.user_id)?.email ?? undefined,
        student_name: people.get(row.user_id)?.name ?? undefined,
    }));
}

/** "Course — Section" for a course-part payment, "Monthly plan — Notive" for a subscription payment. */
function paymentLabels(row: {
    subscription_plan?: string | null;
    course_sections?: { name?: string; courses?: { name?: string } | null } | null;
}): { course_name?: string; section_name?: string } {
    if (row.subscription_plan) return { course_name: 'Monthly plan', section_name: planLabel(row.subscription_plan) };
    return { course_name: row.course_sections?.courses?.name, section_name: row.course_sections?.name };
}

// ===== ADMIN ROLES & TEAM =====
export type AdminRole = 'super_admin' | 'content_manager' | 'finance_manager' | 'analyst' | 'support';

export const ADMIN_ROLE_LABELS: Record<AdminRole, string> = {
    super_admin: 'Super Admin',
    content_manager: 'Content Manager',
    finance_manager: 'Finance Manager',
    analyst: 'Analyst',
    support: 'Support Agent',
};

export const ADMIN_ROLE_DESCRIPTIONS: Record<AdminRole, string> = {
    super_admin: 'Full access to everything, including team management',
    content_manager: 'Courses, questions, content uploads, sections & pricing',
    finance_manager: 'Payments, coupons, student access management',
    analyst: 'Analytics dashboards, student roster, question intelligence',
    support: 'Student access management, view payments',
};

// Which admin tabs each role can see
export const ROLE_PERMISSIONS: Record<AdminRole, string[]> = {
    super_admin: ['courses', 'questions', 'sections', 'students', 'users', 'finance', 'analytics', 'team', 'notifications', 'support', 'notive'],
    content_manager: ['courses', 'questions', 'sections'],
    finance_manager: ['finance', 'students'],
    analyst: ['analytics', 'notive'],
    support: ['students', 'finance', 'support', 'notive'],
};

export interface TeamMember {
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
    admin_role: AdminRole;
    created_at: string;
}

export async function adminGetTeamMembers(supabase: SupabaseClient, signal?: AbortSignal): Promise<TeamMember[]> {
    const { data, error } = await supabase
        .from('profiles')
        .select('id, email, first_name, last_name, admin_role, created_at')
        .not('admin_role', 'is', null)
        .order('created_at')
        .abortSignal(signal!);

    if (error) {
        throwIfAborted(error, signal);
        console.error('Error fetching team:', error);
        return [];
    }
    return (data || []) as TeamMember[];
}

export async function adminSetUserRole(supabase: SupabaseClient, userId: string, role: AdminRole): Promise<{ error: Error | null }> {
    const { error } = await supabase
        .from('profiles')
        .update({ admin_role: role, is_admin: true })
        .eq('id', userId);
    return { error: error ? new Error(error.message) : null };
}

export async function adminRemoveUserRole(supabase: SupabaseClient, userId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase
        .from('profiles')
        .update({ admin_role: null, is_admin: false })
        .eq('id', userId);
    return { error: error ? new Error(error.message) : null };
}

export async function adminFindUserByEmail(supabase: SupabaseClient, email: string, signal?: AbortSignal): Promise<{ id: string; email: string; first_name: string | null; last_name: string | null } | null> {
    // ilike, for a case-insensitive match; its wildcards (% and _, common in
    // emails like first_name@...) are escaped so only that exact address matches.
    const exact = email.trim().replace(/[\\%_]/g, '\\$&');
    const { data, error } = await supabase
        .from('profiles')
        .select('id, email, first_name, last_name')
        .ilike('email', exact)
        .abortSignal(signal!)
        .maybeSingle();

    if (error || !data) return null;
    return data;
}

/** Names and emails for the given user ids (for admin lists that only store ids). */
export async function adminGetProfileLabels(supabase: SupabaseClient, ids: string[], signal?: AbortSignal): Promise<Map<string, { email: string | null; name: string | null }>> {
    const out = new Map<string, { email: string | null; name: string | null }>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 100) {
        const { data, error } = await supabase
            .from('profiles')
            .select('id, email, first_name, last_name')
            .in('id', unique.slice(i, i + 100))
            .abortSignal(signal!);
        if (error) { throwIfAborted(error, signal); console.error('Error fetching profiles:', error.message); break; }
        for (const p of data ?? []) {
            const name = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
            out.set(p.id, { email: p.email ?? null, name: name || null });
        }
    }
    return out;
}

// ===== USERS (super admins: every account, and deleting one for good) =====
// Both need supabase/admin-users.sql.
export interface PlatformUser {
    id: string;
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    admin_role: AdminRole | null;
    created_at: string;
    /** Latest sign-in or open tab; null if never. */
    last_active: string | null;
    /** How they sign in: "google", "email"… */
    providers: string[];
    /** Course blocks they can open now (paid or free). */
    access_count: number;
    paid_count: number;
    paid_total: number;
    test_count: number;
}

/** The message for an error from these functions; says to run the SQL if it hasn't been. */
const usersError = (error: { code?: string; message: string }) =>
    new Error(error.code === 'PGRST202' ? 'Run supabase/admin-users.sql in the Supabase SQL Editor first.' : error.message);

export async function adminListUsers(supabase: SupabaseClient): Promise<PlatformUser[]> {
    const { data, error } = await supabase.rpc('admin_list_users');
    if (error) throw usersError(error);
    return (data ?? []).map((u: PlatformUser) => ({ ...u, paid_total: Number(u.paid_total), providers: u.providers ?? [] }));
}

/**
 * Deletes the account and everything about it, all or nothing. Returns how
 * many rows went from each table. Never your own account or an admin's.
 */
export async function adminDeleteUser(supabase: SupabaseClient, userId: string): Promise<Record<string, number>> {
    const { data, error } = await supabase.rpc('admin_delete_user', { target: userId });
    if (error) throw usersError(error);
    return data ?? {};
}

/** One course quiz a student has used questions in (supabase/quiz-setup.sql). */
export interface QuizUse {
    lesson_id: string;
    quiz: string;
    course: string;
    /** Questions in the quiz now. */
    questions: number;
    /** Questions the student has used at least once. */
    used: number;
    /** Questions used up (in the student's review list). */
    used_up: number;
    last_used_at: string | null;
}

const quizUsesError = (error: { code?: string; message: string }) =>
    new Error(error.code === 'PGRST202' ? 'Run supabase/quiz-setup.sql in the Supabase SQL Editor first.' : error.message);

/** A student's quiz uses, per quiz (super admins). */
export async function adminGetQuizUses(supabase: SupabaseClient, userId: string): Promise<QuizUse[]> {
    const { data, error } = await supabase.rpc('admin_quiz_uses', { p_user: userId });
    if (error) throw quizUsesError(error);
    return data ?? [];
}

/** Gives a student every use of one quiz's questions back. Returns how many questions had uses. */
export async function adminResetQuizUses(supabase: SupabaseClient, userId: string, lessonId: string): Promise<number> {
    const { data, error } = await supabase.rpc('admin_reset_quiz_uses', { p_user: userId, p_lesson_id: lessonId });
    if (error) throw quizUsesError(error);
    return data ?? 0;
}

// ===== SUPPORT MESSAGES =====
export interface SupportMessageRow {
    id: string;
    user_id: string | null;
    first_name: string | null;
    last_name: string | null;
    email: string;
    subject: string;
    message: string;
    status: 'open' | 'resolved';
    created_at: string;
    resolved_at: string | null;
}

// Submit a contact-support message. Works for logged-out visitors too (the
// RLS insert policy allows anyone); user_id is attached when available.
export async function submitSupportMessage(
    supabase: SupabaseClient,
    payload: {
        user_id?: string | null;
        first_name?: string | null;
        last_name?: string | null;
        email: string;
        subject: string;
        message: string;
    }
): Promise<{ error: Error | null }> {
    const { error } = await supabase.from('support_messages').insert({
        user_id: payload.user_id ?? null,
        first_name: payload.first_name ?? null,
        last_name: payload.last_name ?? null,
        email: payload.email,
        subject: payload.subject,
        message: payload.message,
    });
    return { error: error ? new Error(error.message) : null };
}

export async function adminGetSupportMessages(supabase: SupabaseClient, signal?: AbortSignal): Promise<SupportMessageRow[]> {
    const { data, error } = await supabase
        .from('support_messages')
        .select('*')
        .order('created_at', { ascending: false })
        .abortSignal(signal!);

    if (error) {
        throwIfAborted(error, signal);
        console.error('Error fetching support messages:', error);
        return [];
    }
    return (data || []) as SupportMessageRow[];
}

export async function adminUpdateSupportMessageStatus(
    supabase: SupabaseClient,
    id: string,
    status: 'open' | 'resolved'
): Promise<{ error: Error | null }> {
    const { error } = await supabase
        .from('support_messages')
        .update({ status, resolved_at: status === 'resolved' ? new Date().toISOString() : null })
        .eq('id', id);
    return { error: error ? new Error(error.message) : null };
}

// ===== NOTIFICATIONS =====
export async function getNotifications(supabase: SupabaseClient, userId: string, signal?: AbortSignal): Promise<NotificationRow[]> {
    const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(20)
        .abortSignal(signal!);

    if (error) {
        throwIfAborted(error, signal);
        console.error('Error fetching notifications:', error);
        return [];
    }
    return data || [];
}

export async function markNotificationAsRead(supabase: SupabaseClient, notificationId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('id', notificationId);
    return { error: error ? new Error(error.message) : null };
}

export async function markAllNotificationsAsRead(supabase: SupabaseClient, userId: string): Promise<{ error: Error | null }> {
    const { error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('user_id', userId)
        .eq('is_read', false);
    return { error: error ? new Error(error.message) : null };
}

// ===== NOTIFICATIONS (ADMIN) =====
export async function adminSendNotification(
    supabase: SupabaseClient,
    payload: { title: string; message: string; type: string; link: string; targetUserId: string }
): Promise<{ error: Error | null; recipientCount?: number }> {
    try {
        if (payload.targetUserId === 'all') {
            // Fetch all user IDs to broadcast.
            // REQUIRES: "Admins can view all profiles" RLS policy to be applied
            // (run fix-admin-rls.sql in Supabase SQL Editor if this returns only 1 user).
            const { data: users, error: fetchError } = await supabase
                .from('profiles')
                .select('id');

            if (fetchError) return { error: new Error(fetchError.message) };
            if (!users || users.length === 0) return { error: null, recipientCount: 0 };

            const notificationRows = users.map(u => ({
                user_id: u.id,
                title: payload.title,
                message: payload.message,
                type: payload.type,
                link: payload.link || null,
            }));

            // Batch in groups of 500 to stay well within Supabase's request size limits
            const BATCH_SIZE = 500;
            for (let i = 0; i < notificationRows.length; i += BATCH_SIZE) {
                const batch = notificationRows.slice(i, i + BATCH_SIZE);
                const { error } = await supabase.from('notifications').insert(batch);
                if (error) return { error: new Error(error.message) };
            }

            return { error: null, recipientCount: users.length };
        } else {
            // Send to a single user
            const { error } = await supabase.from('notifications').insert({
                user_id: payload.targetUserId,
                title: payload.title,
                message: payload.message,
                type: payload.type,
                link: payload.link || null,
            });
            return { error: error ? new Error(error.message) : null, recipientCount: error ? 0 : 1 };
        }
    } catch (e: any) {
        return { error: new Error(e.message) };
    }
}
