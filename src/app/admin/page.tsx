'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/AppLayout';
import {
    Plus, Trash2, Edit3, Save, X, Loader2, BookOpen, HelpCircle,
    AlertTriangle, Layers, Users, CreditCard, Tag, CheckCircle, XCircle,
    Gift, BarChart2, TrendingUp, TrendingDown, Activity, Award,
    Upload, FileText, Image as ImageIcon, Shield, UserCog, Search, Crown, UsersRound,
    ArrowLeft, FolderTree, Video, FileQuestion, Bell, Send, MessageSquare, Mail, Tags, Check, GripVertical, Brain, NotebookPen, RefreshCw
} from 'lucide-react';
import { PLANS, subscriptionLive, subscriptionState } from '@/lib/subscriptions';
import { RichTextToolbar, RichTextPreview } from '@/components/RichTextEditor';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/Toast';
import { useSupabase } from '@/contexts/SupabaseContext';
import { isAbortError } from '@/hooks/useAbortController';
import { toRichText, toPlainText } from '@/lib/richText';
import { bunnyConfigured, uploadLessonVideo, VIDEO_EXTENSIONS } from '@/lib/bunnyUpload';
import { contentTypeFor, lessonFileMismatch } from '@/lib/courseContent';
import FileLibrary, { type LibraryQuiz } from '@/components/admin/FileLibrary';
import StudentCell from '@/components/admin/StudentCell';
import UsersTab from '@/components/admin/UsersTab';
import NotiveAdmin from '@/components/admin/NotiveAdmin';
import QuestionCardFields, { type QuestionCardFieldsHandle } from '@/components/admin/QuestionCardFields';
import PreparedCardsModal from '@/components/admin/PreparedCardsModal';
import QuestionNoteField, { type QuestionNoteFieldHandle } from '@/components/admin/QuestionNoteField';
import { adminImportQuestionNotes, NOTE_MAX } from '@/lib/notive/questionNotes';
import { adminImportQuestionCards, CARD_MAX } from '@/lib/preparedCards';
import { useDragReorder, moveItem, type DropSpot } from '@/components/admin/useDragReorder';
import {
    getCourses, getAllQuestions, groupLessonsBySubject, adminSaveOrder,
    adminSaveCourse, adminDeleteCourse,
    adminSaveQuestion, adminDeleteQuestion, adminBulkImportQuestions, adminMoveQuestions, adminDeleteQuestions,
    getQuestionTaxonomy, adminSaveQuestionSubject, adminDeleteQuestionSubject, adminSaveQuestionTopic, adminDeleteQuestionTopic,
    adminSetQuestionsTopic, QuestionSubjectRow, QuestionTopicRow, adminEnsureQuestionTopics, subjectTopicKey, taxonomyKey,
    adminSaveSection, adminDeleteSection, adminAssignModulesToSection, adminUpdateCoursePaymentSettings, adminSetCourseOnSale, courseOnSale,
    adminGetAllStudentAccess, adminGrantAccess, adminRevokeAccess,
    adminGetAllPayments, adminGetCoupons, adminSaveCoupon, adminToggleCoupon, adminGetSubscriptions, AdminSubscriptionRow,
    adminGetPlatformStats, adminGetSubjectPerformance, adminGetQuestionAnalytics, adminGetStudentRoster,
    adminUploadQuestionImage, adminUploadCourseContent, adminUpdateTopicContent,
    adminGetTeamMembers, adminSetUserRole, adminRemoveUserRole, adminFindUserByEmail,
    adminSaveModule, adminDeleteModule, adminSaveTopic, adminDeleteTopic,
    getCourseSections,
    CourseWithModules, ModuleWithTopics, TopicWithProgress, QuestionRow, CourseSection, PaymentRow, CouponRow, StudentAccessRow,
    PlatformStats, SubjectPerformance, QuestionAnalytics, StudentSummary,
    AdminRole, ADMIN_ROLE_LABELS, ADMIN_ROLE_DESCRIPTIONS, ROLE_PERMISSIONS, TeamMember, adminSendNotification,
    adminGetSupportMessages, adminUpdateSupportMessageStatus, SupportMessageRow,
    DIFFICULTY_LABELS, difficultyLabel
} from '@/lib/api';

type Tab = 'courses' | 'questions' | 'sections' | 'students' | 'users' | 'finance' | 'analytics' | 'team' | 'notifications' | 'support' | 'notive';

// ── JSON question-import helpers ──
interface ParsedItem {
    topic: string; // the quiz_title label (kept as the topic text when the question gets no topic)
    tag?: { subject: string; topic: string }; // Subject › Topic named in the file
    difficulty?: Difficulty; // named in the file; otherwise the one chosen in the form
    stem: string;
    options: string[];
    correct: number;
    explanation: string;
    card?: { front: string; back: string }; // its prepared flashcard, from flashcard_front and flashcard_back
    note?: string; // its Notive note, from notive_note
}


function slugify(s: string): string {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'q';
}

// ── Placing questions in quizzes ──
// A question belongs to one quiz lesson (topics.lesson_type === 'quiz'), or to
// no quiz ("course bank only"). Lessons are labelled with their position so
// two quizzes with the same name ("Weekly Test") can be told apart.
interface QuizPlace { id: string; course: CourseWithModules; module: ModuleWithTopics; label: string; }

function quizPlaces(courses: CourseWithModules[]): QuizPlace[] {
    return courses.flatMap(course => course.modules.flatMap(module =>
        module.topics
            .map((t, i) => ({ t, label: `Lesson ${i + 1} · ${t.name}` }))
            .filter(({ t }) => t.lesson_type === 'quiz')
            .map(({ t, label }) => ({ id: t.id, course, module, label })),
    ));
}

/** Quiz picker for one course, grouped by module. Empty value = course bank only. */
function QuizSelect({ places, courseName, value, onChange, id }: {
    places: QuizPlace[];
    courseName: string;
    value: string | null | undefined;
    onChange: (lessonId: string | null) => void;
    id?: string;
}) {
    const inCourse = places.filter(p => p.course.name === courseName);
    const modules = [...new Map(inCourse.map(p => [p.module.id, p.module])).values()];
    return (
        <select id={id} className="select" value={value ?? ''} onChange={e => onChange(e.target.value || null)} disabled={!courseName}>
            <option value="">No quiz — course question bank only</option>
            {modules.map(m => (
                <optgroup key={m.id} label={m.name}>
                    {inCourse.filter(p => p.module.id === m.id).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                </optgroup>
            ))}
        </select>
    );
}

// ── Subjects and topics (Create Test's Course › Subject › Topic) ──

const TAX_ROW: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-2)' };

/** Topic picker for one course, grouped by subject. Empty value = no topic. */
function TopicSelect({ courseId, subjects, topics, value, onChange, id }: {
    courseId: string | undefined;
    subjects: QuestionSubjectRow[];
    topics: QuestionTopicRow[];
    value: string | null | undefined;
    onChange: (topicId: string | null) => void;
    id?: string;
}) {
    const inCourse = subjects.filter(s => s.course_id === courseId);
    return (
        <select id={id} className="select" value={value ?? ''} onChange={e => onChange(e.target.value || null)} disabled={!courseId}>
            <option value="">No topic yet</option>
            {inCourse.map(s => (
                <optgroup key={s.id} label={s.name}>
                    {topics.filter(t => t.subject_id === s.id).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </optgroup>
            ))}
        </select>
    );
}

/** A subject or topic name with a question count, rename in place, and delete. */
/**
 * Ways to answer a support message, each with the reply filled in. A mailto:
 * link only works where a mail app is set up: on a Mac without one it opened
 * a blank page. So Gmail and Outlook on the web are offered too.
 */
function supportReplyLinks(m: SupportMessageRow) {
    const e = encodeURIComponent;
    const subject = /^re:/i.test(m.subject.trim()) ? m.subject : `Re: ${m.subject}`;
    const original = m.message.length > 1500 ? `${m.message.slice(0, 1500)}…` : m.message;
    const body = `Hi ${m.first_name?.trim() || 'there'},\n\n\n\n---\n`
        + `On ${new Date(m.created_at).toLocaleString()}, ${m.email} wrote:\n`
        + original.split('\n').map(line => `> ${line}`).join('\n');
    return {
        gmail: `https://mail.google.com/mail/?view=cm&fs=1&to=${e(m.email)}&su=${e(subject)}&body=${e(body)}`,
        outlook: `https://outlook.office.com/mail/deeplink/compose?to=${e(m.email)}&subject=${e(subject)}&body=${e(body)}`,
        mailApp: `mailto:${m.email}?subject=${e(subject)}&body=${e(body)}`,
    };
}

function TaxonomyRow({ name, count, onRename, onDelete, strong, handle }: {
    name: string;
    count: number;
    onRename: (name: string) => Promise<boolean>;
    onDelete: () => void;
    strong?: boolean;
    /** A drag handle to reorder the row. */
    handle?: React.ReactNode;
}) {
    const [editing, setEditing] = useState(false);
    const [value, setValue] = useState(name);
    const [busy, setBusy] = useState(false);
    const save = async () => {
        const next = value.trim();
        if (!next || next === name) { setEditing(false); setValue(name); return; }
        setBusy(true);
        if (await onRename(next)) setEditing(false);
        setBusy(false);
    };
    if (editing) {
        return (
            <form style={TAX_ROW} onSubmit={e => { e.preventDefault(); save(); }}>
                <input className="input" value={value} onChange={e => setValue(e.target.value)} maxLength={120} autoFocus aria-label={`New name for ${name}`} />
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy} aria-label="Save name">
                    {busy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Check size={14} />}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setEditing(false); setValue(name); }} aria-label="Cancel"><X size={14} /></button>
            </form>
        );
    }
    return (
        <div style={TAX_ROW}>
            {handle}
            <span style={{ fontWeight: strong ? 600 : 400, flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{name}</span>
            <span className="text-xs text-secondary" style={{ whiteSpace: 'nowrap' }}>{count} question{count === 1 ? '' : 's'}</span>
            <button className="btn btn-ghost btn-sm" style={{ padding: 4 }} onClick={() => { setValue(name); setEditing(true); }} aria-label={`Rename ${name}`}><Edit3 size={14} /></button>
            <button className="btn btn-ghost btn-sm" style={{ padding: 4, color: 'var(--color-danger)' }} onClick={onDelete} aria-label={`Delete ${name}`}><Trash2 size={14} /></button>
        </div>
    );
}

/** "New subject…" / "New topic…" input with an Add button. */
function AddNameRow({ placeholder, label, onAdd }: { placeholder: string; label: string; onAdd: (name: string) => Promise<boolean> }) {
    const [value, setValue] = useState('');
    const [busy, setBusy] = useState(false);
    return (
        <form style={TAX_ROW} onSubmit={async e => {
            e.preventDefault();
            if (!value.trim()) return;
            setBusy(true);
            if (await onAdd(value.trim())) setValue('');
            setBusy(false);
        }}>
            <input className="input" value={value} onChange={e => setValue(e.target.value)} placeholder={placeholder} maxLength={120} aria-label={placeholder} />
            <button type="submit" className="btn btn-secondary btn-sm" disabled={busy || !value.trim()} style={{ whiteSpace: 'nowrap' }}>
                {busy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Plus size={14} />} {label}
            </button>
        </form>
    );
}

type Difficulty = 'easy' | 'medium' | 'hard';
const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];

// The names students see, accepted in files too.
const DIFFICULTY_NAMES: Record<string, Difficulty> = { moderate: 'medium', difficult: 'hard' };

// Optional "difficulty": easy, medium or hard (or moderate, difficult), in any
// capitals. Returns undefined when not given, null (with an error) when it's
// something else.
function readDifficulty(from: unknown, where: string, errors: string[]): Difficulty | null | undefined {
    const raw = (from && typeof from === 'object' ? (from as { difficulty?: unknown }).difficulty : undefined);
    if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) return undefined;
    const text = String(raw).trim().toLowerCase();
    const value = (DIFFICULTY_NAMES[text] ?? text) as Difficulty;
    if (DIFFICULTIES.includes(value)) return value;
    errors.push(`${where}: "difficulty" must be easy, moderate (medium) or difficult (hard), not "${String(raw)}"`);
    return null;
}

// Optional "subject" and "topic" names, which go together: one without the
// other is an error. Returns undefined when neither is given.
function readTag(from: unknown, where: string, errors: string[]): { subject: string; topic: string } | null | undefined {
    const clean = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');
    const o = (from && typeof from === 'object' ? from : {}) as { subject?: unknown; topic?: unknown };
    const subject = clean(o.subject), topic = clean(o.topic);
    if (!subject && !topic) return undefined;
    if (!subject || !topic) { errors.push(`${where}: give both "subject" and "topic", or neither`); return null; }
    if (subject.length > 120 || topic.length > 120) { errors.push(`${where}: subject and topic names can be at most 120 characters`); return null; }
    return { subject, topic };
}

// Optional "flashcard_front" and "flashcard_back": the question's prepared
// flashcard, with the Flashcards sheet's rules (both or neither, each up to
// CARD_MAX characters). Returns undefined when neither is given.
function readCard(from: unknown, where: string, errors: string[]): { front: string; back: string } | null | undefined {
    const o = (from && typeof from === 'object' ? from : {}) as { flashcard_front?: unknown; flashcard_back?: unknown };
    const text = (v: unknown) => (v === undefined || v === null ? '' : toRichText(String(v).trim()));
    const front = text(o.flashcard_front), back = text(o.flashcard_back);
    if (!front && !back) return undefined;
    if (!front || !back) { errors.push(`${where}: give both "flashcard_front" and "flashcard_back", or neither`); return null; }
    for (const [field, value] of [['flashcard_front', front], ['flashcard_back', back]]) {
        if (value.length > CARD_MAX) { errors.push(`${where}: "${field}" is ${value.length} characters; the most is ${CARD_MAX}`); return null; }
    }
    return { front, back };
}

// Optional "notive_note": the explanation students add to Notive, up to
// NOTE_MAX characters. Returns undefined when not given.
function readNote(from: unknown, where: string, errors: string[]): string | null | undefined {
    const v = (from && typeof from === 'object' ? from : {}) as { notive_note?: unknown };
    const note = v.notive_note === undefined || v.notive_note === null ? '' : toRichText(String(v.notive_note).trim());
    if (!note) return undefined;
    if (note.length > NOTE_MAX) { errors.push(`${where}: "notive_note" is ${note.length} characters; the most is ${NOTE_MAX}`); return null; }
    return note;
}

// Parse an uploaded JSON file into validated question items. Accepts an array
// of quizzes ([{ quiz_title, subject?, topic?, questions: [...] }]) or a single
// quiz object. A question's own subject + topic replace its quiz's.
function parseQuestionJson(text: string): { items: ParsedItem[]; errors: string[] } {
    const errors: string[] = [];
    const items: ParsedItem[] = [];
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch (e) {
        return { items: [], errors: ['Invalid JSON — check the file. ' + (e as Error).message] };
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const quizzes: any[] = Array.isArray(data) ? data : [data];
    quizzes.forEach((quiz, qi) => {
        const topic = String(quiz?.quiz_title || quiz?.title || 'Imported').trim() || 'Imported';
        const qs = Array.isArray(quiz?.questions) ? quiz.questions : (Array.isArray(quiz) ? quiz : null);
        if (!qs) { errors.push(`Quiz ${qi + 1}: missing a "questions" array`); return; }
        const quizTag = readTag(quiz, `Quiz "${topic}"`, errors);
        if (quizTag === null) return;
        const quizDifficulty = readDifficulty(quiz, `Quiz "${topic}"`, errors);
        if (quizDifficulty === null) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        qs.forEach((q: any, i: number) => {
            const label = q?.title ? `"${q.title}"` : `Quiz ${qi + 1} Q${i + 1}`;
            // Banks often arrive as HTML with \(…\) math; store the app's own
            // markup instead (we never store raw HTML).
            const stem = toRichText(String(q?.content ?? q?.stem ?? '').trim());
            const options = Array.isArray(q?.options) ? q.options.map((o: unknown) => toRichText(String(o))) : [];
            const correct = Number(q?.correct ?? q?.correct_answer);
            if (!stem) { errors.push(`${label}: missing question text`); return; }
            if (options.length < 2) { errors.push(`${label}: needs at least 2 options`); return; }
            if (!Number.isInteger(correct) || correct < 0 || correct >= options.length) {
                errors.push(`${label}: "correct" index ${q?.correct} is out of range (0–${options.length - 1})`);
                return;
            }
            const ownTag = readTag(q, label, errors);
            if (ownTag === null) return;
            const ownDifficulty = readDifficulty(q, label, errors);
            if (ownDifficulty === null) return;
            const card = readCard(q, label, errors);
            if (card === null) return;
            const note = readNote(q, label, errors);
            if (note === null) return;
            items.push({
                topic, tag: ownTag ?? quizTag, difficulty: ownDifficulty ?? quizDifficulty,
                stem, options, correct, explanation: toRichText(String(q?.explanation ?? '')), card, note,
            });
        });
    });
    return { items, errors };
}

export default function AdminPage() {
    const { profile, user, loading: authLoading } = useAuth();
    const { addToast } = useToast();
    const supabase = useSupabase();
    const router = useRouter();

    const [tab, setTab] = useState<Tab>('courses');
    const [loading, setLoading] = useState(true);
    // Keep a ref to courses so the tab-data effect can read it without depending on it
    const coursesRef = useRef<CourseWithModules[]>([]);

    // Courses tab
    const [courses, setCourses] = useState<CourseWithModules[]>([]);
    // Keep ref in sync with state
    useEffect(() => { coursesRef.current = courses; }, [courses]);
    const [editingCourse, setEditingCourse] = useState<Partial<CourseWithModules> | null>(null);
    const [editingCourseIsNew, setEditingCourseIsNew] = useState(false); // a new course picks its ID; an existing one keeps it
    const [savingCourse, setSavingCourse] = useState(false);
    const [savingSaleId, setSavingSaleId] = useState<string | null>(null);

    // Modules/Topics state
    const [managingCourseStructure, setManagingCourseStructure] = useState<string | null>(null);
    const [editingModule, setEditingModule] = useState<Partial<ModuleWithTopics> | null>(null);
    const [savingModule, setSavingModule] = useState(false);
    const [editingTopic, setEditingTopic] = useState<Partial<TopicWithProgress> | null>(null);
    const [savingTopic, setSavingTopic] = useState(false);

    // Questions tab
    const [questions, setQuestions] = useState<QuestionRow[]>([]);
    const [editingQuestion, setEditingQuestion] = useState<Partial<QuestionRow> | null>(null);
    const cardFieldsRef = useRef<QuestionCardFieldsHandle>(null);
    const noteFieldRef = useRef<QuestionNoteFieldHandle>(null);
    const [cardsOpen, setCardsOpen] = useState(false);
    const [savingQuestion, setSavingQuestion] = useState(false);
    const [questionFilter, setQuestionFilter] = useState('');
    const stemRef = useRef<HTMLTextAreaElement>(null);
    const explanationRef = useRef<HTMLTextAreaElement>(null);
    const topicDescriptionRef = useRef<HTMLTextAreaElement>(null);

    // JSON import — questions are tied to a course by picking it here. The
    // chosen course name becomes both the subject (how questions link to a
    // course) and the source. Difficulty defaults to 'medium'.
    const [importOpen, setImportOpen] = useState(false);
    const [importCourseName, setImportCourseName] = useState('');
    const [importLessonId, setImportLessonId] = useState<string | null>(null);
    const [importDifficulty, setImportDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
    const [importSource, setImportSource] = useState<QuestionRow['source']>('official-imat');
    const [importTopicId, setImportTopicId] = useState<string | null>(null);
    // Questions tab: subjects and topics, the course/subject/topic filter
    // ('' | 'course:<name>' | 'subject:<id>' | 'topic:<id>' | 'none:<course name>'),
    // and ticked questions for the batch actions (move to a topic or quiz, delete).
    const [qSubjects, setQSubjects] = useState<QuestionSubjectRow[]>([]);
    const [qTopics, setQTopics] = useState<QuestionTopicRow[]>([]);
    const [questionScope, setQuestionScope] = useState('');
    const [selectedQIds, setSelectedQIds] = useState<Set<string>>(new Set());
    const [topicTarget, setTopicTarget] = useState('');
    const [taxonomyOpen, setTaxonomyOpen] = useState(false);
    const [taxonomyCourseId, setTaxonomyCourseId] = useState('');
    const [moveTarget, setMoveTarget] = useState('');
    const [moving, setMoving] = useState(false);
    const [importItems, setImportItems] = useState<ParsedItem[]>([]);
    const [importErrors, setImportErrors] = useState<string[]>([]);
    const [importFileName, setImportFileName] = useState('');
    const [importing, setImporting] = useState(false);

    // Content upload state
    const [uploadingContent, setUploadingContent] = useState(false);
    const [uploadPercent, setUploadPercent] = useState<number | null>(null); // video uploads to Bunny
    const [bunnyReady, setBunnyReady] = useState(false); // videos go to Bunny Stream
    const [contentCourseId, setContentCourseId] = useState('');
    const [contentTopicId, setContentTopicId] = useState('');
    const [libraryKey, setLibraryKey] = useState(0); // reloads the file library after an upload

    // Sections tab
    const [selectedCourseId, setSelectedCourseId] = useState('');
    const [sections, setSections] = useState<CourseSection[]>([]);
    const [editingSection, setEditingSection] = useState<Partial<CourseSection> | null>(null);
    const [savingSection, setSavingSection] = useState(false);
    const [courseExpiry, setCourseExpiry] = useState('');
    const [courseInstallment, setCourseInstallment] = useState(false);

    // Students tab
    const [studentAccess, setStudentAccess] = useState<StudentAccessRow[]>([]);
    const [allSections, setAllSections] = useState<(CourseSection & { courseName: string })[]>([]);
    const [grantUserId, setGrantUserId] = useState('');
    const [grantSectionId, setGrantSectionId] = useState('');
    const [grantNotes, setGrantNotes] = useState('');
    const [grantLoading, setGrantLoading] = useState(false);

    // Finance tab
    const [payments, setPayments] = useState<PaymentRow[]>([]);
    const [coupons, setCoupons] = useState<CouponRow[]>([]);
    const [financeSubTab, setFinanceSubTab] = useState<'payments' | 'plans' | 'coupons'>('payments');
    const [subscriptions, setSubscriptions] = useState<AdminSubscriptionRow[]>([]);
    const [paymentFilter, setPaymentFilter] = useState<string>('all');
    const [newCoupon, setNewCoupon] = useState<Partial<CouponRow>>({ type: 'percentage', value: 10, is_active: true });
    const [savingCoupon, setSavingCoupon] = useState(false);

    // Analytics tab
    const [platformStats, setPlatformStats] = useState<PlatformStats | null>(null);
    const [subjectPerf, setSubjectPerf] = useState<SubjectPerformance[]>([]);
    const [questionAnalytics, setQuestionAnalytics] = useState<QuestionAnalytics[]>([]);
    const [studentRoster, setStudentRoster] = useState<StudentSummary[]>([]);
    const [qSortBy, setQSortBy] = useState<'hardest' | 'easiest' | 'mostAttempted'>('hardest');
    const [analyticsLoading, setAnalyticsLoading] = useState(false);

    // Team tab
    const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
    const [teamEmail, setTeamEmail] = useState('');
    const [teamRole, setTeamRole] = useState<AdminRole>('content_manager');
    const [teamSearchResult, setTeamSearchResult] = useState<{ id: string; email: string; first_name: string | null; last_name: string | null } | null>(null);
    const [teamSearching, setTeamSearching] = useState(false);
    const [teamSaving, setTeamSaving] = useState(false);

    // Notifications tab
    const [notificationPayload, setNotificationPayload] = useState({ title: '', message: '', type: 'system', link: '', targetUserId: 'all' });
    const [sendingNotification, setSendingNotification] = useState(false);

    // Support tab
    const [supportMessages, setSupportMessages] = useState<SupportMessageRow[]>([]);
    const [supportFilter, setSupportFilter] = useState<'open' | 'all'>('open');
    const [updatingSupportId, setUpdatingSupportId] = useState<string | null>(null);
    /** The message whose reply options are open. */
    const [replyMenuFor, setReplyMenuFor] = useState<string | null>(null);

    // Role-based permissions
    const userRole = profile?.admin_role as AdminRole | null;
    const allowedTabs = userRole ? ROLE_PERMISSIONS[userRole] || [] : [];
    const canSeeTab = (t: string) => allowedTabs.includes(t);

    // Set initial tab to first allowed tab
    useEffect(() => {
        if (allowedTabs.length > 0 && !canSeeTab(tab)) {
            setTab(allowedTabs[0] as Tab);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userRole]);

    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            try {
                const [c, q, tax] = await Promise.all([
                    getCourses(supabase, undefined, controller.signal),
                    getAllQuestions(supabase, controller.signal),
                    getQuestionTaxonomy(supabase, controller.signal),
                ]);
                setCourses(c);
                setQuestions(q);
                setQSubjects(tax.subjects);
                setQTopics(tax.topics);
                setLoading(false);
            } catch (err) {
                if (isAbortError(err)) return;
                console.error('Admin init load error:', err);
            }
        }
        load();
        return () => controller.abort('AbortError');
    }, [supabase]);

    // Load sections when course changes
    useEffect(() => {
        if (!selectedCourseId) return;
        const controller = new AbortController();
        async function loadSections() {
            try {
                const sects = await getCourseSections(supabase, selectedCourseId, undefined, controller.signal);
                setSections(sects);
            } catch (err) {
                if (isAbortError(err)) return;
                console.error('Load sections error:', err);
            }
        }
        loadSections();
        const course = courses.find(c => c.id === selectedCourseId) as (CourseWithModules & { expiry_date?: string; is_installment?: boolean }) | undefined;
        if (course) {
            setCourseExpiry((course.expiry_date as string | undefined) || '');
            setCourseInstallment((course.is_installment as boolean | undefined) || false);
        }
        return () => controller.abort('AbortError');
    }, [selectedCourseId, courses, supabase]);

    // Load students and finance data on tab switch
    // NOTE: We intentionally exclude `courses` from deps and read it via coursesRef
    // to prevent this effect from re-running every time a course/module is saved.
    useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        async function loadTabData() {
            try {
                if (tab === 'students') {
                    const access = await adminGetAllStudentAccess(supabase, signal);
                    setStudentAccess(access);
                    // Read latest courses from ref — avoids stale closure without adding
                    // courses as a reactive dependency (which caused cascading re-fetches)
                    const results = await Promise.all(
                        coursesRef.current.map(c =>
                            getCourseSections(supabase, c.id, undefined, signal).then(sects =>
                                sects.map(s => ({ ...s, courseName: c.name }))
                            )
                        )
                    );
                    setAllSections(results.flat());
                }
                if (tab === 'finance') {
                    const [p, c] = await Promise.all([
                        adminGetAllPayments(supabase, signal),
                        adminGetCoupons(supabase, signal),
                    ]);
                    setPayments(p);
                    setCoupons(c);
                    // Separate, so the payments still show before subscriptions.sql has run.
                    adminGetSubscriptions(supabase, signal)
                        .then(setSubscriptions)
                        .catch(err => { if (!isAbortError(err)) console.error('Subscriptions load error:', err); });
                }
                if (tab === 'analytics') {
                    setAnalyticsLoading(true);
                    const [stats, subj, qana, roster] = await Promise.all([
                        adminGetPlatformStats(supabase, signal),
                        adminGetSubjectPerformance(supabase, signal),
                        adminGetQuestionAnalytics(supabase, 30, qSortBy, signal),
                        adminGetStudentRoster(supabase, signal),
                    ]);
                    setPlatformStats(stats);
                    setSubjectPerf(subj);
                    setQuestionAnalytics(qana);
                    setStudentRoster(roster);
                    setAnalyticsLoading(false);
                }
                if (tab === 'team') {
                    const members = await adminGetTeamMembers(supabase, signal);
                    setTeamMembers(members);
                }
                if (tab === 'support') {
                    const msgs = await adminGetSupportMessages(supabase, signal);
                    setSupportMessages(msgs);
                }
            } catch (err) {
                // Always reset analytics loading flag — even on abort — so the
                // spinner is never left stuck after a quick tab switch.
                setAnalyticsLoading(false);
                if (isAbortError(err)) return;
                console.error('Tab data load error:', err);
            }
        }
        loadTabData();
        return () => controller.abort('AbortError');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab, qSortBy, supabase]);

    // Revenue and Paid Students (the cards at the top) load with the page, for
    // the roles that can see Finance, and stay current: again when the admin
    // comes back to this browser tab, and every minute while it's open.
    const canSeeFinance = canSeeTab('finance');
    useEffect(() => {
        if (!canSeeFinance) return;
        let controller: AbortController | null = null;
        const refresh = async () => {
            if (document.visibilityState !== 'visible') return;
            controller?.abort('AbortError');
            const mine = controller = new AbortController();
            try {
                const p = await adminGetAllPayments(supabase, mine.signal);
                if (!mine.signal.aborted) setPayments(p);
            } catch (err) {
                // Keep the last numbers if a refresh fails.
                if (!isAbortError(err)) console.error('Payments refresh error:', err);
            }
        };
        refresh();
        const timer = setInterval(refresh, 60_000);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
            controller?.abort('AbortError');
        };
    }, [canSeeFinance, supabase]);

    // Whether lesson videos go to Bunny Stream (its keys are set on the server).
    useEffect(() => {
        if (!profile?.admin_role) return;
        let cancelled = false;
        bunnyConfigured().then(ready => { if (!cancelled) setBunnyReady(ready); });
        return () => { cancelled = true; };
    }, [profile?.admin_role]);

    // Leaving the page would stop an upload in progress.
    useEffect(() => {
        if (!uploadingContent) return;
        const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [uploadingContent]);

    // Drag to reorder courses, study blocks, subjects and topics.
    const drag = useDragReorder();

    // Auth resolved and there's no session at all (signed out, or an
    // expired/invalid session, not "logged in but not an admin"): send them
    // to login instead of stranding them on a denial screen. In an effect:
    // navigating while rendering upsets React.
    const signedOut = !authLoading && !user;
    useEffect(() => {
        if (signedOut) router.replace('/login');
    }, [signedOut, router]);

    // Auth is still resolving (initial session/profile fetch) — don't judge
    // admin status yet, or we'll flash "Access Denied" on every load/expired
    // session before we actually know who the user is. Also shown while a
    // signed-out visitor is sent to login.
    if (authLoading || !user) {
        return (
            <AppLayout>
                <div className="page-wrapper" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '60vh' }}>
                    <Loader2 size={32} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)' }} />
                </div>
            </AppLayout>
        );
    }

    if (!profile?.admin_role) {
        return (
            <AppLayout>
                <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '60vh', textAlign: 'center' }}>
                    <AlertTriangle size={48} style={{ color: 'var(--color-danger)', marginBottom: 'var(--space-4)' }} />
                    <h1 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, marginBottom: 'var(--space-2)' }}>Access Denied</h1>
                    <p className="text-secondary">You need admin privileges to access this page.</p>
                </div>
            </AppLayout>
        );
    }

    // ===== COURSE HANDLERS =====
    const handleSaveCourse = async () => {
        if (!editingCourse || !editingCourse.id?.trim() || !editingCourse.name) return;
        setSavingCourse(true);
        const { error } = await adminSaveCourse(supabase, {
            id: editingCourse.id.trim(),
            name: editingCourse.name,
            icon: editingCourse.icon || '📚',
            color: editingCourse.color || '#6D5CE8',
            description: editingCourse.description || '',
            total_lessons: editingCourse.total_lessons || 0,
            total_questions: editingCourse.total_questions || 0,
            sort_order: editingCourse.sort_order || courses.length,
        }, editingCourseIsNew);
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Course saved!', 'success');
            setCourses(await getCourses(supabase));
            setEditingCourse(null);
        }
        setSavingCourse(false);
    };

    // On sale ⇄ view only. Saves at once; the table shows the new state only once saved.
    const handleToggleOnSale = async (course: CourseWithModules) => {
        const next = !courseOnSale(course);
        setSavingSaleId(course.id);
        const { error } = await adminSetCourseOnSale(supabase, course.id, next);
        if (error) {
            addToast(error.message, 'error');
        } else {
            setCourses(prev => prev.map(c => c.id === course.id ? { ...c, on_sale: next } : c));
            addToast(next ? `${course.name} is on sale.` : `${course.name} is view only: students can see it but not buy it.`, 'success');
        }
        setSavingSaleId(null);
    };

    const handleDeleteCourse = async (courseId: string) => {
        if (!confirm('Delete this course and all its data?')) return;
        const { error } = await adminDeleteCourse(supabase, courseId);
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Course deleted', 'success');
            setCourses(prev => prev.filter(c => c.id !== courseId));
            if (taxonomyCourseId === courseId) setTaxonomyCourseId('');
            await reloadTaxonomy(); // its subjects and topics went with it
        }
    };

    // ===== MODULE HANDLERS =====
    const handleSaveModule = async () => {
        if (!editingModule || !managingCourseStructure || !editingModule.name) return;
        setSavingModule(true);
        // A new module gets an ID of its own (never one already used in any course).
        const { error } = await adminSaveModule(supabase, {
            id: editingModule.id || undefined,
            course_id: managingCourseStructure,
            name: editingModule.name,
            sort_order: editingModule.sort_order || 0,
        });
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Module saved', 'success');
            setCourses(await getCourses(supabase));
            setEditingModule(null);
        }
        setSavingModule(false);
    };

    const handleDeleteModule = async (moduleId: string) => {
        if (!confirm('Delete this module and all its topics?')) return;
        const { error } = await adminDeleteModule(supabase, moduleId);
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Module deleted', 'success');
            setCourses(await getCourses(supabase));
        }
    };

    // ===== DRAG TO REORDER =====
    // Each drop shows the new order straight away, saves only the rows whose
    // order changed, then reloads, so a failed save shows the real order.

    const saveOrder = async (table: Parameters<typeof adminSaveOrder>[1], rows: Parameters<typeof adminSaveOrder>[2]) => {
        if (rows.length === 0) return;
        const { error } = await adminSaveOrder(supabase, table, rows);
        if (error) addToast(`Couldn’t save the new order: ${error.message}`, 'error');
    };

    /** A list's new order after a drop, numbered from `first`, and the rows that changed. */
    const reorder = <T extends { id: string; sort_order: number }>(list: T[], id: string, spot: DropSpot, first = 1) => {
        const order = new Map(moveItem(list, id, spot.id, spot.after).map((x, i) => [x.id, first + i]));
        const changed = list.filter(x => x.sort_order !== order.get(x.id)).map(x => ({ id: x.id, sort_order: order.get(x.id)! }));
        return { order, changed };
    };

    // Courses count from 0, like a new course (sort order = number of courses).
    const handleReorderCourses = async (id: string, spot: DropSpot) => {
        const { order, changed } = reorder(courses, id, spot, 0);
        setCourses(prev => prev.map(c => ({ ...c, sort_order: order.get(c.id) ?? c.sort_order })).sort((a, b) => a.sort_order - b.sort_order));
        await saveOrder('courses', changed);
        setCourses(await getCourses(supabase));
    };

    const handleReorderModules = async (course: CourseWithModules, id: string, spot: DropSpot) => {
        const { order, changed } = reorder(course.modules, id, spot);
        setCourses(prev => prev.map(c => c.id !== course.id ? c : {
            ...c, modules: c.modules.map(m => ({ ...m, sort_order: order.get(m.id) ?? m.sort_order })).sort((a, b) => a.sort_order - b.sort_order),
        }));
        await saveOrder('modules', changed);
        setCourses(await getCourses(supabase));
    };

    // Subjects have one order per course: it applies in every study block,
    // the student course page and Create Test.
    const handleReorderSubjects = async (courseId: string, id: string, spot: DropSpot) => {
        const { order, changed } = reorder(qSubjects.filter(s => s.course_id === courseId), id, spot);
        setQSubjects(prev => prev.map(s => ({ ...s, sort_order: order.get(s.id) ?? s.sort_order })).sort((a, b) => a.sort_order - b.sort_order));
        await saveOrder('question_subjects', changed);
        await reloadTaxonomy();
    };

    const handleReorderQTopics = async (subjectId: string, id: string, spot: DropSpot) => {
        const { order, changed } = reorder(qTopics.filter(t => t.subject_id === subjectId), id, spot);
        setQTopics(prev => prev.map(t => ({ ...t, sort_order: order.get(t.id) ?? t.sort_order })).sort((a, b) => a.sort_order - b.sort_order));
        await saveOrder('question_topics', changed);
        await reloadTaxonomy();
    };

    /**
     * A topic dropped in its study block: before or after another topic (it
     * joins that topic's subject), or on a subject heading (`into`: first in
     * that subject; null = No subject). The block's topics are then numbered
     * 1, 2, 3… in the order shown.
     */
    const handleDropTopic = async (course: CourseWithModules, mod: ModuleWithTopics, topicId: string, to: DropSpot | { into: string | null }) => {
        const courseSubjects = qSubjects.filter(s => s.course_id === course.id);
        const shown = groupLessonsBySubject(mod.topics, courseSubjects)
            .flatMap(g => g.topics.map(t => ({ id: t.id, topic: t, subjectId: g.subject?.id ?? null })));
        const dragged = shown.find(x => x.id === topicId);
        if (!dragged) return;
        let next: typeof shown;
        if ('into' in to) {
            next = shown.filter(x => x.id !== topicId);
            const at = next.findIndex(x => x.subjectId === to.into);
            next.splice(at === -1 ? next.length : at, 0, { ...dragged, subjectId: to.into });
        } else {
            const target = shown.find(x => x.id === to.id);
            if (!target) return;
            next = moveItem(shown, topicId, to.id, to.after)
                .map(x => x.id === topicId ? { ...x, subjectId: target.subjectId } : x);
        }
        const subjectChanged = next.find(x => x.id === topicId)!.subjectId !== dragged.subjectId;
        const rows = next.flatMap((x, i) => {
            const moved = x.id === topicId && subjectChanged;
            if (x.topic.sort_order === i + 1 && !moved) return [];
            return [{ id: x.id, sort_order: i + 1, ...(moved ? { subject_id: x.subjectId } : {}) }];
        });
        setCourses(prev => prev.map(c => c.id !== course.id ? c : {
            ...c, modules: c.modules.map(m => m.id !== mod.id ? m : {
                ...m, topics: next.map((x, i) => ({ ...x.topic, sort_order: i + 1, subject_id: x.id === topicId ? x.subjectId : x.topic.subject_id })),
            }),
        }));
        await saveOrder('topics', rows);
        setCourses(await getCourses(supabase));
    };

    // ===== TOPIC HANDLERS =====
    const handleSaveTopic = async () => {
        if (!editingTopic || !editingTopic.module_id || !editingTopic.name) return;
        setSavingTopic(true);
        // A new topic gets an ID of its own (never one already used in any course).
        const { error } = await adminSaveTopic(supabase, {
            id: editingTopic.id || undefined,
            module_id: editingTopic.module_id,
            name: editingTopic.name,
            lesson_type: editingTopic.lesson_type || 'video',
            sort_order: editingTopic.sort_order || 0,
            allow_download: !!editingTopic.allow_download,
            description: editingTopic.description?.trim() || null,
            subject_id: editingTopic.subject_id || null,
        });
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Topic saved', 'success');
            setCourses(await getCourses(supabase));
            setEditingTopic(null);
        }
        setSavingTopic(false);
    };

    const handleDeleteTopic = async (topicId: string) => {
        if (!confirm('Delete this topic?')) return;
        const { error } = await adminDeleteTopic(supabase, topicId);
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Topic deleted', 'success');
            setCourses(await getCourses(supabase));
        }
    };

    // ===== QUESTION HANDLERS =====
    const handleSaveQuestion = async () => {
        if (!editingQuestion || !editingQuestion.id || !editingQuestion.stem) return;
        setSavingQuestion(true);
        const tagged = editingQuestion.topic_id ? topicById.get(editingQuestion.topic_id) : undefined;
        const { error } = await adminSaveQuestion(supabase, {
            id: editingQuestion.id,
            subject: editingQuestion.subject || '',
            // The topic text (shown in analytics) follows the chosen topic.
            topic: tagged?.name ?? editingQuestion.topic ?? '',
            topic_id: tagged?.id ?? null,
            difficulty: editingQuestion.difficulty || 'medium',
            stem: editingQuestion.stem,
            options: editingQuestion.options || ['A) ', 'B) ', 'C) ', 'D) ', 'E) '],
            correct_answer: editingQuestion.correct_answer ?? 0,
            explanation: editingQuestion.explanation || '',
            source: editingQuestion.source || 'locomotive-original',
            year: editingQuestion.year || null,
            image_url: editingQuestion.image_url || null,
            lesson_id: editingQuestion.lesson_id || null,
        });
        if (error) { addToast(error.message, 'error'); } else {
            // Its flashcard needs the question saved first. If the card fails,
            // the editor stays open so the card text isn't lost.
            const cardError = await cardFieldsRef.current?.save(editingQuestion.id) ?? null;
            const noteError = await noteFieldRef.current?.save(editingQuestion.id) ?? null;
            setQuestions(await getAllQuestions(supabase));
            if (cardError || noteError) {
                addToast(`Question saved, but not its ${[cardError && `flashcard: ${cardError}`, noteError && `Notive note: ${noteError}`].filter(Boolean).join('; ')}`, 'error');
                setSavingQuestion(false);
                return;
            }
            addToast('Question saved!', 'success');
            setEditingQuestion(null);
            setCourses(await getCourses(supabase)); // quiz question counts
        }
        setSavingQuestion(false);
    };

    const handleDeleteQuestion = async (qId: string) => {
        if (!confirm('Delete this question? This can’t be undone, and it also disappears from students’ past test reviews.')) return;
        const { error } = await adminDeleteQuestion(supabase, qId);
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Question deleted', 'success');
            setQuestions(prev => prev.filter(q => q.id !== qId));
            setSelectedQIds(prev => { const next = new Set(prev); next.delete(qId); return next; });
            setCourses(await getCourses(supabase)); // quiz question counts
        }
    };

    const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setImportFileName(file.name);
        try {
            const text = await file.text();
            const { items, errors } = parseQuestionJson(text);
            setImportItems(items);
            setImportErrors(errors);
        } catch {
            setImportItems([]);
            setImportErrors(['Could not read the file.']);
        }
    };

    const handleRunImport = async () => {
        const courseName = importCourseName.trim();
        if (!courseName) { addToast('Select a course for these questions.', 'warning'); return; }
        if (importItems.length === 0) { addToast('No valid questions to import.', 'warning'); return; }
        setImporting(true);
        const importTopic = importTopicId ? topicById.get(importTopicId) : undefined;

        // Subject › Topic named in the file: add the ones the course doesn't have yet.
        const pairs = [...new Map(importItems.filter(it => it.tag).map(it => [subjectTopicKey(it.tag!.subject, it.tag!.topic), it.tag!])).values()];
        let fileTopics = new Map<string, { id: string; name: string }>();
        let added = '';
        if (pairs.length > 0) {
            const course = courses.find(c => c.name === courseName);
            if (!course) { addToast('Choose the course again, then import.', 'warning'); setImporting(false); return; }
            const res = await adminEnsureQuestionTopics(supabase, course.id, pairs);
            if (res.error) { addToast('Import failed: ' + res.error.message, 'error'); setImporting(false); return; }
            fileTopics = res.topics;
            if (res.addedSubjects || res.addedTopics) {
                added = ` Added ${[res.addedSubjects && plural(res.addedSubjects, 'subject'), res.addedTopics && plural(res.addedTopics, 'topic')].filter(Boolean).join(' and ')} to ${courseName}.`;
                await reloadTaxonomy();
            }
        }

        const rows = importItems.map((it, i) => {
            // The file's Subject › Topic wins; otherwise the one chosen in the form.
            const tagged = it.tag ? fileTopics.get(subjectTopicKey(it.tag.subject, it.tag.topic)) : importTopic;
            return {
                id: `imp-${slugify(courseName)}-${slugify(it.topic)}-${i + 1}-${Math.random().toString(36).slice(2, 6)}`,
                // subject links the question to its course (question.subject === course.name);
                // lesson_id puts it in a specific quiz (null = course bank only);
                // topic_id is its Create Test topic (null = sort later).
                // source is a fixed provenance vocabulary (DB CHECK) chosen in the form.
                subject: courseName,
                lesson_id: importLessonId,
                topic_id: tagged?.id ?? null,
                topic: tagged?.name ?? it.topic,
                difficulty: it.difficulty ?? importDifficulty, // the file's, else the form's
                stem: it.stem,
                options: it.options,
                correct_answer: it.correct,
                explanation: it.explanation,
                source: importSource,
                year: null,
            };
        });
        const { imported, error } = await adminBulkImportQuestions(supabase, rows);
        if (error) { setImporting(false); addToast('Import failed: ' + error.message + added, 'error'); return; }

        // Their flashcards, now that the questions (and their new ids) exist.
        const cardRows = rows.flatMap((r, i) => {
            const card = importItems[i].card;
            return card ? [{ question_id: r.id, front: card.front, back: card.back }] : [];
        });
        let cardsNote = '';
        let cardsError = '';
        let notesError = '';
        if (cardRows.length > 0) {
            try {
                const res = await adminImportQuestionCards(supabase, cardRows);
                cardsNote = ` ${plural(res.cards)} got a flashcard.`;
            } catch (err) {
                cardsError = err instanceof Error ? err.message : 'unknown error';
            }
        }
        // And their Notive notes.
        const noteRows = rows.flatMap((r, i) => {
            const note = importItems[i].note;
            return note ? [{ question_id: r.id, body: note }] : [];
        });
        if (noteRows.length > 0) {
            try {
                const res = await adminImportQuestionNotes(supabase, noteRows);
                cardsNote += ` ${plural(res.notes)} got a Notive note.`;
            } catch (err) {
                notesError = err instanceof Error ? err.message : 'unknown error';
            }
        }
        setImporting(false);
        if (cardsError || notesError) {
            const lost = [
                cardsError && `${cardRows.length === 1 ? 'the flashcard wasn’t' : `the ${cardRows.length} flashcards weren’t`} saved (${cardsError})`,
                notesError && `${noteRows.length === 1 ? 'the Notive note wasn’t' : `the ${noteRows.length} Notive notes weren’t`} saved (${notesError})`,
            ].filter(Boolean).join(' and ');
            addToast(`Imported ${plural(imported)}, but ${lost}.`
                + ' Add them in the Flashcards window or the question editor. Don’t import the file again: the questions would be added twice.' + added, 'error', 15000);
        } else {
            addToast(`Imported ${plural(imported)}.${cardsNote}${added}`, 'success');
        }
        const all = await getAllQuestions(supabase);
        setQuestions(all);
        setImportOpen(false);
        setImportItems([]);
        setImportErrors([]);
        setImportFileName('');
        // Quiz question counts are recalculated in the database; reload them.
        setCourses(await getCourses(supabase));
    };

    const plural = (n: number, word = 'question') => `${n} ${word}${n === 1 ? '' : 's'}`;

    // File library: copy a quiz's questions into the quiz topic chosen in Upload Content.
    // Copies are new questions, so editing one never changes the other quiz.
    const handleUseQuiz = async (sourceId: string) => {
        const locate = (id: string) => {
            for (const course of courses) for (const block of course.modules) {
                const topic = block.topics.find(t => t.id === id);
                if (topic) return { course, module: block, topic };
            }
        };
        const from = locate(sourceId), to = locate(contentTopicId);
        if (!from || !to || to.topic.lesson_type !== 'quiz' || from.topic.id === to.topic.id) return;
        // Skip questions the quiz already has (same question and answers), so copying twice adds nothing.
        const same = (q: QuestionRow) => `${q.stem.trim()} ${JSON.stringify(q.options)}`;
        const already = questions.filter(q => q.lesson_id === to.topic.id);
        const have = new Set(already.map(same));
        const source = questions.filter(q => q.lesson_id === from.topic.id);
        const fresh = source.filter(q => !have.has(same(q)));
        const fromName = `“${from.topic.name}” (${from.course.name} › ${from.module.name})`;
        if (fresh.length === 0) {
            addToast(`“${to.topic.name}” already has all ${plural(source.length)} from ${fromName}.`, 'warning');
            return;
        }
        if (!confirm(`Copy ${plural(fresh.length)} from ${fromName} into “${to.topic.name}” (${to.course.name} › ${to.module.name})?`
            + (already.length ? `

They’re added to the ${plural(already.length)} it already has.` : '')
            + (fresh.length < source.length ? ` ${plural(source.length - fresh.length)} it already has ${source.length - fresh.length === 1 ? 'is' : 'are'} skipped.` : '')
            + `

The copies are separate: editing or deleting them doesn’t change “${from.topic.name}”.`)) return;

        // Create Test topics belong to one course: in another course, use the topics
        // with the same names there, adding any it doesn't have (as Import does).
        let tags = new Map<string, { id: string; name: string }>();
        const sameCourse = from.course.id === to.course.id;
        const tagOf = (q: QuestionRow) => {
            const t = q.topic_id ? topicById.get(q.topic_id) : undefined;
            const sub = t && subjectById.get(t.subject_id);
            return t && sub ? { subject: sub.name, topic: t.name } : null;
        };
        let added = '';
        if (!sameCourse) {
            const pairs = [...new Map(fresh.map(tagOf).filter(p => !!p).map(p => [subjectTopicKey(p.subject, p.topic), p])).values()];
            const res = await adminEnsureQuestionTopics(supabase, to.course.id, pairs);
            if (res.error) throw new Error('Copy failed: ' + res.error.message);
            tags = res.topics;
            if (res.addedSubjects || res.addedTopics) {
                added = ` Added ${[res.addedSubjects && plural(res.addedSubjects, 'subject'), res.addedTopics && plural(res.addedTopics, 'topic')].filter(Boolean).join(' and ')} to ${to.course.name}.`;
                await reloadTaxonomy();
            }
        }
        const batch = Date.now().toString(36);
        const rows = fresh.map((q, i) => {
            const tag = tagOf(q);
            const mapped = sameCourse ? null : tag ? tags.get(subjectTopicKey(tag.subject, tag.topic)) : undefined;
            return {
                id: `cp-${slugify(to.course.name)}-${batch}-${i + 1}-${Math.random().toString(36).slice(2, 6)}`,
                subject: to.course.name,
                lesson_id: to.topic.id,
                topic_id: sameCourse ? q.topic_id ?? null : mapped?.id ?? null,
                topic: mapped?.name ?? q.topic,
                difficulty: q.difficulty,
                stem: q.stem,
                options: q.options,
                correct_answer: q.correct_answer,
                explanation: q.explanation,
                source: q.source,
                year: q.year,
                image_url: q.image_url ?? null,
            };
        });
        const { imported, error } = await adminBulkImportQuestions(supabase, rows);
        if (error) throw new Error('Copy failed: ' + error.message + added);
        addToast(`Copied ${plural(imported)} into “${to.topic.name}”.${added}`, 'success');
        setQuestions(await getAllQuestions(supabase));
        // Quiz question counts are recalculated in the database; reload them.
        setCourses(await getCourses(supabase));
    };

    // Move the ticked questions into a quiz, or back to a course's bank.
    // moveTarget is "quiz:<lessonId>" or "bank:<courseName>".
    const handleMoveQuestions = async () => {
        const picked = selectedShown;
        if (!moveTarget || picked.length === 0) return;
        const [kind, ref] = [moveTarget.slice(0, 4), moveTarget.slice(5)];
        const place = kind === 'quiz' ? placeById.get(ref) : undefined;
        const target = place
            ? { subject: place.course.name, lessonId: place.id }
            : { subject: ref, lessonId: null };
        const where = place ? `${place.module.name} › ${place.label}` : `the ${ref} question bank (no quiz)`;
        const otherCourse = picked.filter(q => q.subject !== target.subject && q.topic_id).length;
        if (!confirm(`Move ${plural(picked.length)} to ${where}?` + (otherCourse
            ? `\n\n${plural(otherCourse)} ${otherCourse === 1 ? 'comes' : 'come'} from another course and will lose ${otherCourse === 1 ? 'its' : 'their'} topic, since topics belong to one course.`
            : ''))) return;
        setMoving(true);
        const { error } = await adminMoveQuestions(supabase, picked.map(q => q.id), target);
        setMoving(false);
        if (error) { addToast('Move failed: ' + error.message, 'error'); return; }
        addToast(`Moved ${plural(picked.length)} to ${where}.`, 'success');
        setMoveTarget('');
        setSelectedQIds(new Set());
        setQuestions(await getAllQuestions(supabase));
        setCourses(await getCourses(supabase));
    };

    // Put the ticked questions in a topic, or take them out of theirs.
    // topicTarget is a topic id, or "none".
    const handleSetTopic = async () => {
        const picked = selectedShown;
        if (!topicTarget || picked.length === 0) return;
        let target: { topicId: string; topicName: string; courseName: string } | null = null;
        let message = picked.length === 1
            ? 'Take 1 question out of its topic? It stays in its course and quiz.'
            : `Take ${plural(picked.length)} out of their topics? They stay in their course and quiz.`;
        if (topicTarget !== 'none') {
            const t = topicById.get(topicTarget);
            const s = t && subjectById.get(t.subject_id);
            const c = s && courses.find(c => c.id === s.course_id);
            if (!t || !s || !c) return;
            target = { topicId: t.id, topicName: t.name, courseName: c.name };
            const otherCourse = picked.filter(q => q.subject !== c.name).length;
            message = `Move ${plural(picked.length)} to ${c.name} › ${s.name} › ${t.name}?` + (otherCourse
                ? `\n\n${plural(otherCourse)} ${otherCourse === 1 ? 'is' : 'are'} in another course and will move to ${c.name} too, leaving ${otherCourse === 1 ? 'its' : 'their'} current quiz.`
                : '');
        }
        if (!confirm(message)) return;
        setMoving(true);
        const { error } = await adminSetQuestionsTopic(supabase, picked.map(q => q.id), target);
        setMoving(false);
        if (error) { addToast('Move failed: ' + error.message, 'error'); return; }
        addToast(target ? `Moved ${plural(picked.length)} to ${target.topicName}.` : `Removed the topic from ${plural(picked.length)}.`, 'success');
        setTopicTarget('');
        setSelectedQIds(new Set());
        setQuestions(await getAllQuestions(supabase));
        setCourses(await getCourses(supabase)); // a course change can take questions out of a quiz
    };

    const handleDeleteSelected = async () => {
        const picked = selectedShown;
        if (picked.length === 0) return;
        if (!confirm(`Permanently delete ${plural(picked.length)}? This can’t be undone, and they also disappear from students’ past test reviews.`)) return;
        setMoving(true);
        const { error } = await adminDeleteQuestions(supabase, picked.map(q => q.id));
        setMoving(false);
        // Reload either way: a failure part-way through may have deleted some.
        setSelectedQIds(new Set());
        setQuestions(await getAllQuestions(supabase));
        setCourses(await getCourses(supabase)); // quiz question counts
        if (error) { addToast('Delete failed: ' + error.message, 'error'); return; }
        addToast(`Deleted ${plural(picked.length)}.`, 'success');
    };

    // ===== SUBJECT & TOPIC HANDLERS =====
    const reloadTaxonomy = async () => {
        const tax = await getQuestionTaxonomy(supabase);
        setQSubjects(tax.subjects);
        setQTopics(tax.topics);
    };

    const handleSaveQSubject = async (subject: { id?: string; course_id: string; name: string }) => {
        const { error } = await adminSaveQuestionSubject(supabase, subject);
        if (error) { addToast(error.message, 'error'); return false; }
        await reloadTaxonomy();
        return true;
    };

    const handleDeleteQSubject = async (subject: QuestionSubjectRow) => {
        const topicIds = new Set(qTopics.filter(t => t.subject_id === subject.id).map(t => t.id));
        const n = questions.filter(q => q.topic_id && topicIds.has(q.topic_id)).length;
        const lessons = courses.flatMap(c => c.modules).flatMap(m => m.topics).filter(t => t.subject_id === subject.id).length;
        if (!confirm(`Delete the subject “${subject.name}” and its ${plural(topicIds.size, 'topic')}?`
            + (n ? `\n\nIts ${plural(n)} stay in the course, without a topic.` : '')
            + (lessons ? `\n\nIts ${plural(lessons, 'lesson')} stay in their study blocks, without a subject.` : ''))) return;
        const { error } = await adminDeleteQuestionSubject(supabase, subject.id);
        if (error) { addToast(error.message, 'error'); return; }
        setQuestions(prev => prev.map(q => q.topic_id && topicIds.has(q.topic_id) ? { ...q, topic_id: null } : q));
        if (questionScope === `subject:${subject.id}` || [...topicIds].some(id => questionScope === `topic:${id}`)) setQuestionScope('');
        await reloadTaxonomy();
        if (lessons) setCourses(await getCourses(supabase));
        addToast(`Deleted ${subject.name}.`, 'success');
    };

    const handleSaveQTopic = async (topic: { id?: string; subject_id: string; name: string }) => {
        const { error } = await adminSaveQuestionTopic(supabase, topic);
        if (error) { addToast(error.message, 'error'); return false; }
        if (topic.id) setQuestions(prev => prev.map(q => q.topic_id === topic.id ? { ...q, topic: topic.name } : q));
        await reloadTaxonomy();
        return true;
    };

    const handleDeleteQTopic = async (topic: QuestionTopicRow) => {
        const n = questions.filter(q => q.topic_id === topic.id).length;
        if (!confirm(`Delete the topic “${topic.name}”?` + (n ? `\n\nIts ${plural(n)} stay in the course, without a topic.` : ''))) return;
        const { error } = await adminDeleteQuestionTopic(supabase, topic.id);
        if (error) { addToast(error.message, 'error'); return; }
        setQuestions(prev => prev.map(q => q.topic_id === topic.id ? { ...q, topic_id: null } : q));
        if (questionScope === `topic:${topic.id}`) setQuestionScope('');
        await reloadTaxonomy();
        addToast(`Deleted ${topic.name}.`, 'success');
    };

    const handleQuestionImageUpload = async (file: File): Promise<string | null> => {
        if (!editingQuestion?.id) { addToast('Save question ID first', 'error'); return null; }
        const { url, error } = await adminUploadQuestionImage(supabase, file, editingQuestion.id);
        if (error) { addToast(error.message, 'error'); return null; }
        if (url) setEditingQuestion(prev => prev ? { ...prev, image_url: url } : prev);
        addToast('Image uploaded!', 'success');
        return url;
    };

    const handleContentUpload = async (file: File) => {
        if (!contentCourseId || !contentTopicId) { addToast('Select course and topic first', 'error'); return; }
        if (uploadingContent) return;
        // Whatever the lesson showed before stays in the file library.
        const contentType = contentTypeFor(file.name);
        const isVideo = contentType === 'video';
        const lessonType = courses.flatMap(c => c.modules.flatMap(m => m.topics)).find(t => t.id === contentTopicId)?.lesson_type;
        const mismatch = lessonFileMismatch(lessonType, contentType);
        if (mismatch) { addToast(`${mismatch} Choose another topic, or change its type in the course structure.`, 'error'); return; }
        setUploadingContent(true);

        // Videos go straight to Bunny Stream when it's set up (any size).
        if (isVideo && bunnyReady) {
            setUploadPercent(0);
            try {
                await uploadLessonVideo(contentTopicId, file, setUploadPercent);
                addToast('Video uploaded! Bunny is preparing it; it plays in a few minutes.', 'success');
                setCourses(await getCourses(supabase));
                setLibraryKey(k => k + 1);
            } catch (err) {
                addToast(err instanceof Error ? err.message : 'The upload failed.', 'error');
            }
            setUploadPercent(null);
            setUploadingContent(false);
            return;
        }

        const { url, error } = await adminUploadCourseContent(supabase, file, contentCourseId);
        if (error) { addToast(error.message, 'error'); setUploadingContent(false); return; }
        if (url) {
            setLibraryKey(k => k + 1); // in the library even if attaching it fails
            const { error: updateErr } = await adminUpdateTopicContent(supabase, contentTopicId, url, contentType);
            if (updateErr) { addToast(updateErr.message, 'error'); }
            else {
                const label = contentType === 'pdf' ? 'PDF' : contentType === 'video' ? 'Video' : 'Presentation';
                addToast(`${label} uploaded successfully!`, 'success');
                setCourses(await getCourses(supabase));
            }
        }
        setUploadingContent(false);
    };

    // ===== SECTION HANDLERS =====
    const handleSaveSection = async (moduleIds?: string[]) => {
        if (!editingSection || !editingSection.name || !selectedCourseId) return;
        setSavingSection(true);
        const { id, error } = await adminSaveSection(supabase, {
            id: editingSection.id,
            course_id: selectedCourseId,
            name: editingSection.name,
            section_number: editingSection.section_number || sections.length + 1,
            price: editingSection.price || 0,
            currency: editingSection.currency || 'EUR',
            sort_order: editingSection.sort_order || sections.length,
            includes_memotive: !!editingSection.includes_memotive,
            includes_notive: !!editingSection.includes_notive,
        });

        if (error) { addToast(error.message, 'error'); }
        else {
            if (id && moduleIds) {
                await adminAssignModulesToSection(supabase, id, moduleIds);
            }
            addToast('Section saved!', 'success');
            setSections(await getCourseSections(supabase, selectedCourseId));
            setEditingSection(null);
        }
        setSavingSection(false);
    };

    const handleSaveCourseSettings = async () => {
        if (!selectedCourseId) return;
        const { error } = await adminUpdateCoursePaymentSettings(supabase, selectedCourseId, {
            expiry_date: courseExpiry || null,
            is_installment: courseInstallment,
        });
        if (error) { addToast(error.message, 'error'); } else { addToast('Course settings saved!', 'success'); }
    };

    // ===== GRANT ACCESS HANDLER =====
    // The student is found by their email (what admins know); a user id is
    // accepted too. Access is per paid section.
    const handleGrantAccess = async () => {
        const who = grantUserId.trim();
        if (!who || !grantSectionId) return;
        setGrantLoading(true);
        let userId = who, label = who;
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(who)) {
            const student = await adminFindUserByEmail(supabase, who);
            if (!student) {
                addToast(`No account uses ${who}. The student needs to sign up first, with that email; then grant access.`, 'error');
                setGrantLoading(false);
                return;
            }
            userId = student.id;
            label = [student.first_name, student.last_name].filter(Boolean).join(' ') || student.email;
        }
        const section = allSections.find(s => s.id === grantSectionId);
        const { error } = await adminGrantAccess(supabase, userId, grantSectionId, grantNotes);

        if (error) {
            addToast(/foreign key|violates/i.test(error.message) ? 'No student has that user ID.' : error.message, 'error');
        } else {
            addToast(`Access granted: ${label} can now open ${section ? `${section.courseName} — ${section.name}` : 'that section'}.`, 'success');
            setGrantUserId(''); setGrantSectionId(''); setGrantNotes('');
            setStudentAccess(await adminGetAllStudentAccess(supabase));
        }
        setGrantLoading(false);
    };

    const handleRevokeAccess = async (userId: string, sectionId: string) => {
        const { error } = await adminRevokeAccess(supabase, userId, sectionId);
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Access revoked', 'info');
            setStudentAccess(await adminGetAllStudentAccess(supabase));
        }
    };

    // ===== COUPON HANDLERS =====
    const handleSaveCoupon = async () => {
        if (!newCoupon.code || !newCoupon.value) return;
        setSavingCoupon(true);
        const { error } = await adminSaveCoupon(supabase, {
            code: newCoupon.code.toUpperCase(),
            type: newCoupon.type || 'percentage',
            value: newCoupon.value || 0,
            max_uses: newCoupon.max_uses || null,
            expires_at: newCoupon.expires_at || null,
            is_active: true,
        });
        if (error) { addToast(error.message, 'error'); } else {
            addToast('Coupon created!', 'success');
            setCoupons(await adminGetCoupons(supabase));
            setNewCoupon({ type: 'percentage', value: 10, is_active: true });
        }
        setSavingCoupon(false);
    };

    // ===== NOTIFICATION HANDLER =====
    const handleSendNotification = async () => {
        if (!notificationPayload.title || !notificationPayload.message) {
            addToast('Title and message are required', 'error');
            return;
        }
        setSendingNotification(true);
        const { error, recipientCount } = await adminSendNotification(supabase, notificationPayload);
        if (error) { addToast(error.message, 'error'); } else {
            const target = notificationPayload.targetUserId === 'all'
                ? `${recipientCount ?? '?'} users`
                : '1 user';
            addToast(`Notification sent to ${target}!`, 'success');
            setNotificationPayload({ title: '', message: '', type: 'system', link: '', targetUserId: 'all' });
        }
        setSendingNotification(false);
    };

    const subjectById = new Map(qSubjects.map(s => [s.id, s]));
    const topicById = new Map(qTopics.map(t => [t.id, t]));
    /** "Mathematics › Number System", or null for an untagged question. */
    const topicPath = (topicId: string | null | undefined) => {
        const t = topicId ? topicById.get(topicId) : undefined;
        const s = t && subjectById.get(t.subject_id);
        return t && s ? `${s.name} › ${t.name}` : null;
    };

    const inScope = (q: QuestionRow) => {
        if (!questionScope) return true;
        const i = questionScope.indexOf(':');
        const [kind, ref] = [questionScope.slice(0, i), questionScope.slice(i + 1)];
        const t = q.topic_id ? topicById.get(q.topic_id) : undefined;
        if (kind === 'course') return q.subject === ref;
        if (kind === 'subject') return t?.subject_id === ref;
        if (kind === 'topic') return q.topic_id === ref;
        return q.subject === ref && !t; // 'none': the course's questions with no topic
    };
    const search = questionFilter.trim().toLowerCase();
    const filteredQuestions = questions.filter(q => inScope(q) && (!search
        || [q.subject, q.topic, q.stem, topicPath(q.topic_id) ?? ''].some(text => text.toLowerCase().includes(search))));
    // Batch actions only touch ticked questions that are on screen.
    const selectedShown = filteredQuestions.filter(q => selectedQIds.has(q.id));
    const allShownSelected = filteredQuestions.length > 0 && selectedShown.length === filteredQuestions.length;

    const places = quizPlaces(courses);
    const placeById = new Map(places.map(p => [p.id, p]));

    const filteredPayments = paymentFilter === 'all' ? payments : payments.filter(p => p.status === paymentFilter);
    const paidPayments = payments.filter(p => p.status === 'paid');
    const totalRevenue = paidPayments.reduce((sum, p) => sum + Number(p.amount), 0);
    // People, not payments: a student who bought two blocks counts once.
    const paidStudents = new Set(paidPayments.map(p => p.user_id)).size;

    if (loading) {
        return (
            <AppLayout>
                <div className="page-wrapper" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '60vh' }}>
                    <Loader2 size={32} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)' }} />
                </div>
            </AppLayout>
        );
    }

    const selectedCourse = courses.find(c => c.id === selectedCourseId);

    return (
        <AppLayout>
            <div className="page-wrapper">
                <div className="page-header">
                    <h1>Admin Panel</h1>
                    <p style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                        Manage courses, payments, access, and content
                        {userRole && (
                            <span className="badge" style={{ background: 'rgba(168,85,247,0.15)', color: '#c084fc', marginLeft: 'var(--space-2)' }}>
                                <Shield size={10} style={{ display: 'inline', marginRight: 2 }} />
                                {ADMIN_ROLE_LABELS[userRole]}
                            </span>
                        )}
                    </p>
                </div>

                {/* Stats */}
                <div className="grid grid-4" style={{ marginBottom: 'var(--space-6)' }}>
                    <div className="stat-card">
                        <div className="stat-icon" style={{ background: 'rgba(109, 92, 232,0.15)', color: 'var(--brand-accent-light)' }}><BookOpen size={20} /></div>
                        <div className="stat-value">{courses.length}</div>
                        <div className="stat-label">Courses</div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-icon" style={{ background: 'rgba(16,185,129,0.15)', color: 'var(--color-success-light)' }}><HelpCircle size={20} /></div>
                        <div className="stat-value">{questions.length}</div>
                        <div className="stat-label">Questions</div>
                    </div>
                    {canSeeFinance && (<>
                        <div className="stat-card">
                            <div className="stat-icon" style={{ background: 'rgba(245,158,11,0.15)', color: 'var(--color-warning-light)' }}><CreditCard size={20} /></div>
                            <div className="stat-value">€{totalRevenue.toFixed(0)}</div>
                            <div className="stat-label">Total Revenue</div>
                        </div>
                        <div className="stat-card">
                            <div className="stat-icon" style={{ background: 'rgba(168,85,247,0.15)', color: '#c084fc' }}><Users size={20} /></div>
                            <div className="stat-value">{paidStudents}</div>
                            <div className="stat-label">Paid Students</div>
                        </div>
                    </>)}
                </div>

                {/* Tabs — filtered by role */}
                <div className="admin-tabs" style={{ flexWrap: 'wrap' }}>
                    {([
                        { key: 'courses', label: 'Courses', icon: <BookOpen size={14} /> },
                        { key: 'questions', label: `Questions (${questions.length})`, icon: <HelpCircle size={14} /> },
                        { key: 'sections', label: 'Sections & Pricing', icon: <Layers size={14} /> },
                        { key: 'students', label: 'Student Access', icon: <Users size={14} /> },
                        { key: 'users', label: 'Users', icon: <UsersRound size={14} /> },
                        { key: 'finance', label: 'Finance', icon: <CreditCard size={14} /> },
                        { key: 'analytics', label: 'Analytics', icon: <BarChart2 size={14} /> },
                        { key: 'team', label: 'Team', icon: <UserCog size={14} /> },
                        { key: 'notifications', label: 'Notifications', icon: <Bell size={14} /> },
                        { key: 'notive', label: 'Notes', icon: <NotebookPen size={14} /> },
                        { key: 'support', label: `Support${supportMessages.some(m => m.status === 'open') ? ` (${supportMessages.filter(m => m.status === 'open').length})` : ''}`, icon: <MessageSquare size={14} /> },
                    ] as { key: Tab; label: string; icon: React.ReactNode }[]).filter(t => canSeeTab(t.key)).map(t => (
                        <button key={t.key} className={`admin-tab ${tab === t.key ? 'active' : ''}`} onClick={() => setTab(t.key)}>
                            <span style={{ display: 'inline', verticalAlign: 'middle', marginRight: 6 }}>{t.icon}</span>{t.label}
                        </button>
                    ))}
                </div>

                {/* ===== COURSES TAB ===== */}
                {tab === 'courses' && (
                    <div>
                        {managingCourseStructure ? (() => {
                            const course = courses.find(c => c.id === managingCourseStructure);
                            if (!course) return null;
                            const courseSubjects = qSubjects.filter(s => s.course_id === course.id);
                            return (
                                <div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-6)' }}>
                                        <button className="btn btn-secondary btn-sm" onClick={() => setManagingCourseStructure(null)}>
                                            <ArrowLeft size={14} /> Back to Courses
                                        </button>
                                        <h2 style={{ fontSize: 'var(--fs-xl)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                            {course.icon} {course.name} Structure
                                        </h2>
                                        <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                            <button className="btn btn-secondary btn-sm" onClick={() => { setTaxonomyCourseId(course.id); setTaxonomyOpen(true); }}>
                                                <Tags size={14} /> Subjects
                                            </button>
                                            <button className="btn btn-primary btn-sm" onClick={() => setEditingModule({ id: '', course_id: course.id, name: '', sort_order: (course.modules?.length || 0) + 1 })}>
                                                <Plus size={14} /> Add Module
                                            </button>
                                        </div>
                                    </div>
                                    <p className="text-xs text-secondary" style={{ marginTop: 'calc(-1 * var(--space-4))', marginBottom: 'var(--space-4)' }}>
                                        Course › Study Block › Subject › Topic; students see the same order.
                                        Drag the <GripVertical size={12} style={{ display: 'inline', verticalAlign: 'middle' }} /> handles to reorder study blocks, subjects and topics, or drag a topic under another subject (in the same study block).
                                        You can also set a topic’s subject when you add or edit it.
                                        {courseSubjects.length === 0 && <> {course.name} has no subjects yet: add them with <strong>Subjects</strong>.</>}
                                    </p>

                                    {(!course.modules || course.modules.length === 0) ? (
                                        <div className="card" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--text-tertiary)' }}>
                                            <FolderTree size={32} style={{ margin: '0 auto var(--space-3)' }} />
                                            <p>No modules yet. Add a module to start organizing your course.</p>
                                        </div>
                                    ) : (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                                            {course.modules.map(mod => (
                                                <div key={mod.id} {...drag.target(['module'], mod.id, (d, spot) => handleReorderModules(course, d.id, spot), { className: 'card' })} style={{ padding: 'var(--space-4)' }}>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-primary)', paddingBottom: 'var(--space-3)', marginBottom: 'var(--space-3)' }}>
                                                        <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                            {drag.handle('module', mod.id, `Move ${mod.name}`)}
                                                            <FolderTree size={16} style={{ color: 'var(--brand-accent)' }} /> {mod.name}
                                                        </h3>
                                                        <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                                            <button className="btn btn-secondary btn-sm" onClick={() => setEditingTopic({ id: '', module_id: mod.id, name: '', lesson_type: 'video', question_count: 0, sort_order: (mod.topics?.length || 0) + 1 })}>
                                                                <Plus size={14} /> Add Topic
                                                            </button>
                                                            <button className="btn btn-ghost btn-sm" onClick={() => setEditingModule(mod)}><Edit3 size={14} /></button>
                                                            <button className="btn btn-ghost btn-sm" style={{ color: 'var(--color-danger)' }} onClick={() => handleDeleteModule(mod.id)}><Trash2 size={14} /></button>
                                                        </div>
                                                    </div>

                                                    {(!mod.topics || mod.topics.length === 0) ? (
                                                        <p className="text-secondary text-sm" style={{ padding: 'var(--space-2)', textAlign: 'center', fontStyle: 'italic' }}>No topics in this module yet.</p>
                                                    ) : (
                                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                                                            {groupLessonsBySubject(mod.topics, courseSubjects).map((group, _i, groups) => {
                                                                const subject = group.subject;
                                                                const topicKind = `topic:${mod.id}`;
                                                                return (
                                                                    // A subject's group: drop another subject on it to reorder subjects.
                                                                    <div
                                                                        key={subject?.id ?? 'none'}
                                                                        {...(subject ? drag.target(['subject'], `${mod.id}:${subject.id}`, (d, spot) => handleReorderSubjects(course.id, d.id, { id: subject.id, after: spot.after })) : {})}
                                                                        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
                                                                    >
                                                                        {/* A "No subject" heading only when the block also has subjects. Drop a topic on a heading to put it first in that subject. */}
                                                                        {(subject || groups.length > 1) && (
                                                                            <div
                                                                                {...drag.target([topicKind], `into:${mod.id}:${subject?.id ?? 'none'}`, d => handleDropTopic(course, mod, d.id, { into: subject?.id ?? null }), { into: true })}
                                                                                style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', fontSize: 'var(--fs-xs)', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: subject ? 'var(--text-secondary)' : 'var(--color-warning)' }}
                                                                            >
                                                                                {subject && drag.handle('subject', subject.id, `Move ${subject.name}`)}
                                                                                {subject?.name ?? 'No subject'} <span style={{ fontWeight: 500, color: 'var(--text-tertiary)' }}>· {group.topics.length}</span>
                                                                            </div>
                                                                        )}
                                                                        {group.topics.map(topic => (
                                                                            <div
                                                                                key={topic.id}
                                                                                {...drag.target([topicKind], topic.id, (d, spot) => handleDropTopic(course, mod, d.id, spot))}
                                                                                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-glass)', padding: 'var(--space-2) var(--space-4) var(--space-2) var(--space-2)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-primary)' }}
                                                                            >
                                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                                                                    {drag.handle(topicKind, topic.id, `Move ${topic.name}`)}
                                                                                    {topic.lesson_type === 'video' ? <Video size={14} style={{ color: '#ef4444' }} /> : topic.lesson_type === 'pdf' ? <FileText size={14} style={{ color: '#7C6CF0' }} /> : <FileQuestion size={14} style={{ color: '#10b981' }} />}
                                                                                    <span style={{ fontWeight: 500, fontSize: 'var(--fs-sm)' }}>{topic.name}</span>
                                                                                    {topic.lesson_type === 'quiz' && <span className="badge badge-success" style={{ fontSize: 9 }}>{topic.question_count} Qs</span>}
                                                                                    {topic.content_url && <span className="badge badge-accent" style={{ fontSize: 9 }}>Content Uploaded</span>}
                                                                                    {topic.lesson_type === 'pdf' && topic.content_url && topic.content_type === 'pdf' && (
                                                                                        <span className={`badge ${topic.allow_download ? 'badge-success' : ''}`} style={{ fontSize: 9 }}>
                                                                                            {topic.allow_download ? 'Download allowed' : 'View only'}
                                                                                        </span>
                                                                                    )}
                                                                                </div>
                                                                                <div style={{ display: 'flex', gap: 'var(--space-1)' }}>
                                                                                    <button className="btn btn-ghost btn-sm" style={{ padding: '4px' }} onClick={() => setEditingTopic(topic)}><Edit3 size={14} /></button>
                                                                                    <button className="btn btn-ghost btn-sm" style={{ padding: '4px', color: 'var(--color-danger)' }} onClick={() => handleDeleteTopic(topic.id)}><Trash2 size={14} /></button>
                                                                                </div>
                                                                            </div>
                                                                        ))}
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            );
                        })() : (
                            <>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-4)' }}>
                                    <span className="text-xs text-secondary">
                                        Drag the <GripVertical size={12} style={{ display: 'inline', verticalAlign: 'middle' }} /> handles to change the order students see the courses in.
                                    </span>
                                    <button className="btn btn-primary btn-sm" onClick={() => { setEditingCourseIsNew(true); setEditingCourse({ id: '', name: '', icon: '📚', color: '#6D5CE8', description: '', total_lessons: 0, total_questions: 0, sort_order: courses.length }); }}>
                                        <Plus size={14} /> Add Course
                                    </button>
                                </div>
                                <div className="table-wrapper">
                                    <table>
                                        <thead><tr><th>Icon</th><th>Name</th><th>ID</th><th>Lessons</th><th>Questions</th><th title="View only: students see the course but can't buy it until you put it on sale.">Sale</th><th>Actions</th></tr></thead>
                                        <tbody>
                                            {courses.map(course => {
                                                // Count live from actual data rather than the static
                                                // total_lessons/total_questions columns (which are only set
                                                // manually at course creation and quickly go stale):
                                                //   lessons  = topics across this course's modules
                                                //   questions = bank questions whose subject == course name
                                                const lessonCount = course.modules.reduce((n, m) => n + m.topics.length, 0);
                                                const questionCount = questions.filter(q => q.subject === course.name).length;
                                                return (
                                                <tr key={course.id} {...drag.target(['course'], course.id, (d, spot) => handleReorderCourses(d.id, spot))}>
                                                    <td>
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                            {drag.handle('course', course.id, `Move ${course.name}`)}{course.icon}
                                                        </span>
                                                    </td>
                                                    <td style={{ fontWeight: 500 }}>{course.name}</td>
                                                    <td className="text-secondary text-xs">{course.id}</td>
                                                    <td>{lessonCount}</td>
                                                    <td>{questionCount}</td>
                                                    <td>
                                                        <button
                                                            type="button"
                                                            role="switch"
                                                            aria-checked={courseOnSale(course)}
                                                            aria-label={`${course.name}: ${courseOnSale(course) ? 'on sale' : 'view only'}`}
                                                            className={`sale-switch ${courseOnSale(course) ? 'on' : ''}`}
                                                            disabled={savingSaleId === course.id}
                                                            onClick={() => handleToggleOnSale(course)}
                                                            title={courseOnSale(course) ? 'Students can buy this course. Click to make it view only.' : 'View only: students see it but can’t buy it. Click to put it on sale.'}
                                                        >
                                                            <span className="sale-switch-track"><span className="sale-switch-thumb" /></span>
                                                            <span className="sale-switch-label">{courseOnSale(course) ? 'On sale' : 'View only'}</span>
                                                        </button>
                                                    </td>
                                                    <td>
                                                        <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                                            <button className="btn btn-secondary btn-sm" onClick={() => setManagingCourseStructure(course.id)}><FolderTree size={14} /> Structure</button>
                                                            <button className="btn btn-ghost btn-sm" onClick={() => { setEditingCourseIsNew(false); setEditingCourse(course); }}><Edit3 size={14} /></button>
                                                            <button className="btn btn-ghost btn-sm" style={{ color: 'var(--color-danger)' }} onClick={() => handleDeleteCourse(course.id)}><Trash2 size={14} /></button>
                                                        </div>
                                                    </td>
                                                </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </>
                        )}

                        {/* Content Upload */}
                        <div className="card" style={{ marginTop: 'var(--space-6)' }}>
                            <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                <Upload size={18} /> Upload Content (Videos, PDFs, Presentations)
                            </h3>
                            <p className="text-secondary text-sm" style={{ marginBottom: 'var(--space-4)' }}>
                                {bunnyReady
                                    ? 'Upload videos, PDF study materials, or PowerPoint presentations to any topic. Videos can be any size: they go to Bunny Stream, which streams them in the right quality for each student’s connection. PDFs and presentations: max 50MB.'
                                    : 'Upload videos, PDF study materials, or PowerPoint presentations to any topic. Max 50MB per file.'}
                                {' '}Already uploaded the file for another topic? Choose the topic here, then click <strong>Use in this topic</strong> on the file in the <strong>File library</strong> below.
                            </p>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)', marginBottom: 'var(--space-4)' }}>
                                <div className="input-group">
                                    <label>Course</label>
                                    <select className="select" value={contentCourseId} onChange={e => { setContentCourseId(e.target.value); setContentTopicId(''); }}>
                                        <option value="">Select course...</option>
                                        {courses.map(c => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
                                    </select>
                                </div>
                                <div className="input-group">
                                    <label>Topic</label>
                                    <select className="select" value={contentTopicId} onChange={e => setContentTopicId(e.target.value)} disabled={!contentCourseId}>
                                        <option value="">Select topic...</option>
                                        {contentCourseId && courses.find(c => c.id === contentCourseId)?.modules.flatMap(m =>
                                            m.topics.map(t => (
                                                <option key={t.id} value={t.id}>{m.name} → {t.name} ({t.lesson_type})</option>
                                            ))
                                        )}
                                    </select>
                                </div>
                            </div>
                            <div
                                style={{
                                    border: '2px dashed var(--border-primary)',
                                    borderRadius: 'var(--radius-md)',
                                    padding: 'var(--space-8)',
                                    textAlign: 'center',
                                    background: 'var(--bg-glass)',
                                    cursor: contentCourseId && contentTopicId ? 'pointer' : 'not-allowed',
                                    opacity: contentCourseId && contentTopicId ? 1 : 0.5,
                                    transition: 'all 0.15s ease',
                                    position: 'relative',
                                }}
                                onDragOver={e => { e.preventDefault(); e.currentTarget.style.borderColor = 'var(--brand-accent)'; }}
                                onDragLeave={e => { e.currentTarget.style.borderColor = 'var(--border-primary)'; }}
                                onDrop={e => {
                                    e.preventDefault();
                                    e.currentTarget.style.borderColor = 'var(--border-primary)';
                                    const file = e.dataTransfer.files[0];
                                    if (file) handleContentUpload(file);
                                }}
                                onClick={() => {
                                    if (!contentCourseId || !contentTopicId) return;
                                    const input = document.createElement('input');
                                    input.type = 'file';
                                    input.accept = ['.pdf', '.pptx', '.ppt', ...VIDEO_EXTENSIONS.map(e => `.${e}`)].join(',');
                                    input.onchange = (e) => {
                                        const file = (e.target as HTMLInputElement).files?.[0];
                                        if (file) handleContentUpload(file);
                                    };
                                    input.click();
                                }}
                            >
                                {uploadingContent ? (
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-3)' }}>
                                        <Loader2 size={24} style={{ animation: 'spin 1s linear infinite', color: 'var(--brand-accent-light)' }} />
                                        {uploadPercent === null
                                            ? <span>Uploading...</span>
                                            : <span role="status">Uploading video… {uploadPercent}%. Keep this page open.</span>}
                                    </div>
                                ) : (
                                    <>
                                        <Upload size={32} style={{ color: 'var(--text-tertiary)', marginBottom: 'var(--space-2)' }} />
                                        <p style={{ fontWeight: 600, marginBottom: 'var(--space-1)' }}>Drop file here or click to browse</p>
                                        <p className="text-xs text-secondary">
                                            {bunnyReady ? 'Videos (MP4, WebM, MOV…): any size • PDF, PPTX: max 50MB' : 'MP4, WebM, MOV, PDF, PPTX • Max 50MB'}
                                        </p>
                                    </>
                                )}
                            </div>

                            {/* Show topics with uploaded content */}
                            {contentCourseId && (() => {
                                const c = courses.find(cc => cc.id === contentCourseId);
                                const uploaded = c?.modules.flatMap(m => m.topics.filter(t => t.content_url)) || [];
                                if (uploaded.length === 0) return null;
                                return (
                                    <div style={{ marginTop: 'var(--space-4)' }}>
                                        <label style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-tertiary)', marginBottom: 'var(--space-2)', display: 'block' }}>
                                            Uploaded Content ({uploaded.length} files)
                                        </label>
                                        {uploaded.map(t => (
                                            <div key={t.id} style={{
                                                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                                padding: 'var(--space-2) var(--space-3)', background: 'var(--bg-glass)',
                                                borderRadius: 'var(--radius-sm)', marginBottom: 'var(--space-1)',
                                                fontSize: 'var(--fs-xs)',
                                            }}>
                                                <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                    {t.content_type === 'video' ? <Video size={14} style={{ color: '#ef4444' }} /> : <FileText size={14} style={{ color: 'var(--color-warning)' }} />}
                                                    <strong>{t.name}</strong>
                                                    <span className="badge" style={{ fontSize: 9 }}>{t.content_type}</span>
                                                    {t.content_url?.startsWith('bunny:') && <span className="badge badge-accent" style={{ fontSize: 9 }} title="Streamed by Bunny Stream">Bunny</span>}
                                                </span>
                                                {/* Files are private; the lesson page fetches a signed link. */}
                                                <a href={`/courses/${encodeURIComponent(contentCourseId)}/${encodeURIComponent(t.id)}`} target="_blank" rel="noopener noreferrer" className="text-accent" style={{ fontSize: 'var(--fs-xs)' }}>
                                                    View ↗
                                                </a>
                                            </div>
                                        ))}
                                    </div>
                                );
                            })()}
                        </div>

                        <FileLibrary
                            lesson={(() => {
                                const t = courses.find(c => c.id === contentCourseId)?.modules.flatMap(m => m.topics).find(t => t.id === contentTopicId);
                                return t ? { id: t.id, name: t.name, type: t.lesson_type } : null;
                            })()}
                            quizzes={(() => {
                                const count = new Map<string, number>();
                                for (const q of questions) if (q.lesson_id) count.set(q.lesson_id, (count.get(q.lesson_id) ?? 0) + 1);
                                return courses.flatMap(c => c.modules.flatMap(m => m.topics.filter(t => t.lesson_type === 'quiz').map((t): LibraryQuiz => ({
                                    id: t.id, name: t.name, course: c.name, module: m.name, questions: count.get(t.id) ?? 0,
                                }))));
                            })()}
                            refreshKey={libraryKey}
                            onAttached={async () => setCourses(await getCourses(supabase))}
                            onUseQuiz={handleUseQuiz}
                            toast={addToast}
                        />
                    </div>
                )}

                {/* ===== QUESTIONS TAB ===== */}
                {tab === 'questions' && (
                    <div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 'var(--space-3)', marginBottom: 'var(--space-4)' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', flex: 1, minWidth: 0 }}>
                                <input
                                    className="input"
                                    placeholder="Search questions, topics or keywords..."
                                    value={questionFilter}
                                    onChange={e => { setQuestionFilter(e.target.value); setSelectedQIds(new Set()); }}
                                    style={{ maxWidth: 320 }}
                                />
                                <select
                                    className="select"
                                    aria-label="Show questions from"
                                    value={questionScope}
                                    onChange={e => { setQuestionScope(e.target.value); setSelectedQIds(new Set()); }}
                                    style={{ width: 'auto', maxWidth: 320 }}
                                >
                                    <option value="">All courses, subjects and topics</option>
                                    {courses.map(c => (
                                        <optgroup key={c.id} label={c.name}>
                                            <option value={`course:${c.name}`}>All of {c.name}</option>
                                            {qSubjects.filter(s => s.course_id === c.id).flatMap(s => [
                                                <option key={s.id} value={`subject:${s.id}`}>{s.name} (all topics)</option>,
                                                ...qTopics.filter(t => t.subject_id === s.id).map(t => (
                                                    <option key={t.id} value={`topic:${t.id}`}>{'   '}{s.name} › {t.name}</option>
                                                )),
                                            ])}
                                            <option value={`none:${c.name}`}>No topic yet</option>
                                        </optgroup>
                                    ))}
                                </select>
                            </div>
                            <div style={{ display: 'flex', gap: 'var(--space-2)', flexShrink: 0 }}>
                                <button className="btn btn-secondary btn-sm" onClick={() => { setTaxonomyCourseId(prev => prev || courses[0]?.id || ''); setTaxonomyOpen(true); }}>
                                    <Tags size={14} /> Subjects &amp; Topics
                                </button>
                                <button className="btn btn-secondary btn-sm" onClick={() => setCardsOpen(true)}>
                                    <Brain size={14} /> Flashcards
                                </button>
                                <button className="btn btn-secondary btn-sm" onClick={() => setImportOpen(true)}>
                                    <Upload size={14} /> Import JSON
                                </button>
                                <button className="btn btn-primary btn-sm" onClick={() => setEditingQuestion({ id: '', subject: '', topic: '', topic_id: null, difficulty: 'medium', stem: '', options: ['A) ', 'B) ', 'C) ', 'D) ', 'E) '], correct_answer: 0, explanation: '', source: 'locomotive-original', year: null })}>
                                    <Plus size={14} /> Add Question
                                </button>
                            </div>
                        </div>
                        {filteredQuestions.length > 0 && (
                            <div
                                className="card"
                                role="region"
                                aria-label="Batch actions"
                                style={{
                                    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-3)',
                                    padding: 'var(--space-3) var(--space-4)', marginBottom: 'var(--space-4)',
                                    position: 'sticky', top: 'var(--space-2)', zIndex: 5,
                                    ...(selectedShown.length > 0 ? { borderColor: 'var(--brand-accent)' } : {}),
                                }}
                            >
                                {selectedShown.length === 0 ? (
                                    <span className="text-sm text-secondary">
                                        Tick questions to move or delete several at once. The box in the table header ticks {filteredQuestions.length === 1 ? 'the 1' : `all ${filteredQuestions.length}`} shown.
                                    </span>
                                ) : (
                                    <>
                                        <strong className="text-sm" style={{ whiteSpace: 'nowrap' }}>{plural(selectedShown.length)} ticked</strong>
                                        <div style={{ display: 'flex', gap: 'var(--space-2)', flex: '1 1 260px' }}>
                                            <select className="select" aria-label="Topic to move them to" value={topicTarget} onChange={e => setTopicTarget(e.target.value)} style={{ minWidth: 0 }}>
                                                <option value="">Move to a topic…</option>
                                                <option value="none">No topic (take out of topic)</option>
                                                {courses.map(c => {
                                                    const subjects = qSubjects.filter(s => s.course_id === c.id);
                                                    if (!qTopics.some(t => subjects.some(s => s.id === t.subject_id))) return null;
                                                    return (
                                                        <optgroup key={c.id} label={c.name}>
                                                            {subjects.flatMap(s => qTopics.filter(t => t.subject_id === s.id).map(t => (
                                                                <option key={t.id} value={t.id}>{s.name} › {t.name}</option>
                                                            )))}
                                                        </optgroup>
                                                    );
                                                })}
                                            </select>
                                            <button className="btn btn-primary btn-sm" onClick={handleSetTopic} disabled={!topicTarget || moving} style={{ whiteSpace: 'nowrap' }}>
                                                <Tags size={14} /> Move
                                            </button>
                                        </div>
                                        <div style={{ display: 'flex', gap: 'var(--space-2)', flex: '1 1 260px' }}>
                                            <select className="select" aria-label="Quiz to move them to" value={moveTarget} onChange={e => setMoveTarget(e.target.value)} style={{ minWidth: 0 }}>
                                                <option value="">Move to a quiz…</option>
                                                {courses.map(c => (
                                                    <optgroup key={c.id} label={c.name}>
                                                        <option value={`bank:${c.name}`}>No quiz — course question bank only</option>
                                                        {places.filter(p => p.course.id === c.id).map(p => (
                                                            <option key={p.id} value={`quiz:${p.id}`}>{p.module.name} › {p.label}</option>
                                                        ))}
                                                    </optgroup>
                                                ))}
                                            </select>
                                            <button className="btn btn-primary btn-sm" onClick={handleMoveQuestions} disabled={!moveTarget || moving} style={{ whiteSpace: 'nowrap' }}>
                                                <FolderTree size={14} /> Move
                                            </button>
                                        </div>
                                        <button className="btn btn-secondary btn-sm" onClick={handleDeleteSelected} disabled={moving} style={{ color: 'var(--color-danger)', whiteSpace: 'nowrap' }}>
                                            <Trash2 size={14} /> Delete {selectedShown.length}
                                        </button>
                                        <button className="btn btn-ghost btn-sm" onClick={() => setSelectedQIds(new Set())} disabled={moving}>Clear</button>
                                        {moving && <Loader2 size={16} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)' }} />}
                                    </>
                                )}
                            </div>
                        )}
                        <div className="table-wrapper">
                            <table>
                                <thead><tr>
                                    <th style={{ width: 36 }}>
                                        <input
                                            type="checkbox"
                                            aria-label={allShownSelected ? 'Untick all questions shown' : 'Tick all questions shown'}
                                            checked={allShownSelected}
                                            ref={el => { if (el) el.indeterminate = selectedShown.length > 0 && !allShownSelected; }}
                                            onChange={() => setSelectedQIds(allShownSelected ? new Set() : new Set(filteredQuestions.map(q => q.id)))}
                                            style={{ width: 16, height: 16, accentColor: 'var(--brand-accent)', cursor: 'pointer' }}
                                        />
                                    </th>
                                    <th>Course</th><th>Subject › Topic</th><th>Quiz</th><th style={{ maxWidth: 300 }}>Stem</th><th>Difficulty</th><th>Source</th><th>Actions</th>
                                </tr></thead>
                                <tbody>
                                    {filteredQuestions.map(q => (
                                        <tr key={q.id} style={selectedQIds.has(q.id) ? { background: 'rgba(109, 92, 232, 0.08)' } : undefined}>
                                            <td>
                                                <input
                                                    type="checkbox"
                                                    aria-label={`Tick question ${toPlainText(q.stem).slice(0, 60)}`}
                                                    checked={selectedQIds.has(q.id)}
                                                    onChange={() => setSelectedQIds(prev => {
                                                        const next = new Set(prev);
                                                        if (next.has(q.id)) next.delete(q.id);
                                                        else next.add(q.id);
                                                        return next;
                                                    })}
                                                    style={{ width: 16, height: 16, accentColor: 'var(--brand-accent)', cursor: 'pointer' }}
                                                />
                                            </td>
                                            <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{q.subject}</td>
                                            <td className="text-sm" style={{ whiteSpace: 'nowrap' }}>
                                                {topicPath(q.topic_id) ?? <span className="text-secondary" title={q.topic ? `Old topic text: ${q.topic}` : undefined}>No topic yet</span>}
                                            </td>
                                            <td className="text-sm" style={{ whiteSpace: 'nowrap' }}>
                                                {q.lesson_id && placeById.get(q.lesson_id)
                                                    ? <>{placeById.get(q.lesson_id)!.module.name} › {placeById.get(q.lesson_id)!.label}</>
                                                    : <span className="text-secondary">Course bank</span>}
                                            </td>
                                            <td style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{toPlainText(q.stem)}</td>
                                            <td><span className={`badge ${q.difficulty === 'easy' ? 'badge-accent' : q.difficulty === 'hard' ? 'badge-danger' : ''}`}>{difficultyLabel(q.difficulty)}</span></td>
                                            <td className="text-xs text-secondary">{q.source}</td>
                                            <td>
                                                <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                                    {/* Open older HTML-imported questions in the app's markup, so saving cleans them up. */}
                                                    <button className="btn btn-ghost btn-sm" onClick={() => setEditingQuestion({ ...q, stem: toRichText(q.stem), options: q.options.map(o => toRichText(String(o))), explanation: toRichText(q.explanation || '') })}><Edit3 size={14} /></button>
                                                    <button className="btn btn-ghost btn-sm" style={{ color: 'var(--color-danger)' }} onClick={() => handleDeleteQuestion(q.id)}><Trash2 size={14} /></button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p className="text-xs text-secondary" style={{ marginTop: 'var(--space-3)' }}>Showing {filteredQuestions.length} of {questions.length} questions</p>
                    </div>
                )}

                {/* ===== SECTIONS TAB ===== */}
                {tab === 'sections' && (
                    <div>
                        {/* Course selector */}
                        <div className="card" style={{ marginBottom: 'var(--space-5)' }}>
                            <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)' }}>Course Payment Settings</h3>
                            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr auto', gap: 'var(--space-4)', alignItems: 'end' }}>
                                <div className="input-group">
                                    <label>Select Course</label>
                                    <select className="select" value={selectedCourseId} onChange={e => setSelectedCourseId(e.target.value)}>
                                        <option value="">Choose a course...</option>
                                        {courses.map(c => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
                                    </select>
                                </div>
                                <div className="input-group">
                                    <label>Exam / Expiry Date</label>
                                    <input className="input" type="date" value={courseExpiry} onChange={e => setCourseExpiry(e.target.value)} disabled={!selectedCourseId} />
                                </div>
                                <div className="input-group">
                                    <label>Mode</label>
                                    <select className="select" value={courseInstallment ? 'installment' : 'single'} onChange={e => setCourseInstallment(e.target.value === 'installment')} disabled={!selectedCourseId}>
                                        <option value="single">Single Payment</option>
                                        <option value="installment">Installments</option>
                                    </select>
                                </div>
                                <button className="btn btn-primary btn-sm" disabled={!selectedCourseId} onClick={handleSaveCourseSettings}><Save size={14} /> Save</button>
                            </div>
                        </div>

                        {selectedCourseId && (
                            <>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)' }}>
                                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600 }}>
                                        {selectedCourse?.name} — Sections ({sections.length})
                                    </h3>
                                    <button className="btn btn-primary btn-sm" onClick={() => setEditingSection({ name: '', section_number: sections.length + 1, price: 0, currency: 'EUR', sort_order: sections.length })}>
                                        <Plus size={14} /> Add Section
                                    </button>
                                </div>

                                {sections.length === 0 ? (
                                    <div className="card" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--text-tertiary)' }}>
                                        <Layers size={32} style={{ margin: '0 auto var(--space-3)' }} />
                                        <p>No sections yet. Add sections to enable payments for this course.</p>
                                    </div>
                                ) : (
                                    <div className="table-wrapper">
                                        <table>
                                            <thead><tr><th>#</th><th>Section Name</th><th>Price</th><th>Currency</th><th>Modules</th><th>Memotive</th><th>Notive</th><th>Actions</th></tr></thead>
                                            <tbody>
                                                {sections.map(s => (
                                                    <tr key={s.id}>
                                                        <td style={{ fontWeight: 700, color: 'var(--brand-accent-light)' }}>{s.section_number}</td>
                                                        <td style={{ fontWeight: 500 }}>{s.name}</td>
                                                        <td>€{Number(s.price).toFixed(2)}</td>
                                                        <td className="text-secondary text-xs">{s.currency}</td>
                                                        <td className="text-secondary text-xs">{(s.moduleIds || []).length} modules</td>
                                                        <td>{s.includes_memotive ? <span className="badge badge-success">Included</span> : <span className="text-secondary text-xs">—</span>}</td>
                                                        <td>{s.includes_notive ? <span className="badge badge-success">Included</span> : <span className="text-secondary text-xs">—</span>}</td>
                                                        <td>
                                                            <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                                                <button className="btn btn-ghost btn-sm" onClick={() => setEditingSection(s)}><Edit3 size={14} /></button>
                                                                <button className="btn btn-ghost btn-sm" style={{ color: 'var(--color-danger)' }} onClick={async () => {
                                                                    const { error } = await adminDeleteSection(supabase, s.id);
                                                                    if (error) { addToast(error.message, 'error'); } else {
                                                                        addToast('Section deleted', 'success');
                                                                        setSections(await getCourseSections(supabase, selectedCourseId));
                                                                    }
                                                                }}><Trash2 size={14} /></button>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                )}

                {/* ===== STUDENTS TAB ===== */}
                {tab === 'students' && (
                    <div>
                        {/* Grant access form */}
                        <div className="card" style={{ marginBottom: 'var(--space-5)' }}>
                            <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)' }}>
                                <Gift size={16} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 8 }} />
                                Grant Free Access
                            </h3>
                            <div style={{ display: 'grid', gridTemplateColumns: '2fr 2fr 3fr auto', gap: 'var(--space-4)', alignItems: 'end' }}>
                                <div className="input-group">
                                    <label htmlFor="grant-student">Student email</label>
                                    <input id="grant-student" className="input" type="email" autoComplete="off" value={grantUserId} onChange={e => setGrantUserId(e.target.value)} placeholder="student@example.com" />
                                </div>
                                <div className="input-group">
                                    <label htmlFor="grant-section">Course section</label>
                                    <select id="grant-section" className="select" value={grantSectionId} onChange={e => setGrantSectionId(e.target.value)} disabled={allSections.length === 0}>
                                        <option value="">{allSections.length === 0 ? 'No paid sections yet' : 'Select section...'}</option>
                                        {allSections.map(s => (
                                            <option key={s.id} value={s.id}>{s.courseName} — {s.name}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="input-group">
                                    <label>Notes (optional)</label>
                                    <input className="input" value={grantNotes} onChange={e => setGrantNotes(e.target.value)} placeholder="e.g. Scholarship, promotion..." />
                                </div>
                                <button className="btn btn-primary btn-sm" disabled={!grantUserId.trim() || !grantSectionId || grantLoading} onClick={handleGrantAccess}>
                                    {grantLoading ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Gift size={14} />} Grant
                                </button>
                            </div>
                            <p className="text-xs text-secondary" style={{ marginTop: 'var(--space-3)' }}>
                                Access is given per paid section: the student can open that section’s modules. Course content that isn’t in any section is already open to every student.
                                {' '}The student must have an account first. Sections and the modules in them are set up under <strong>Sections &amp; Pricing</strong>.
                            </p>
                        </div>

                        <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)' }}>All Student Access</h3>
                        <div className="table-wrapper">
                            <table>
                                <thead><tr><th>Student</th><th>Course</th><th>Section</th><th>Status</th><th>Granted</th><th>Notes</th><th>Actions</th></tr></thead>
                                <tbody>
                                    {studentAccess.length === 0 ? (
                                        <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-tertiary)', padding: 'var(--space-6)' }}>No student access records yet</td></tr>
                                    ) : studentAccess.map(a => (
                                        <tr key={a.id}>
                                            <td style={{ maxWidth: 220 }}>
                                                <StudentCell name={a.student_name} email={a.student_email} userId={a.user_id} />
                                            </td>
                                            <td className="text-sm">{a.course_name}</td>
                                            <td className="text-sm">{a.section_name}</td>
                                            <td>
                                                <span className={`badge ${a.status === 'active' ? 'badge-success' : a.status === 'free_grant' ? 'badge-accent' : 'badge-danger'}`}>
                                                    {a.status === 'free_grant' ? '🎁 Free' : a.status}
                                                </span>
                                            </td>
                                            <td className="text-xs text-secondary">{new Date(a.granted_at).toLocaleDateString()}</td>
                                            <td className="text-xs text-secondary">{a.notes || '—'}</td>
                                            <td>
                                                {(a.status === 'active' || a.status === 'free_grant') && (
                                                    <button className="btn btn-ghost btn-sm" style={{ color: 'var(--color-danger)' }} onClick={() => handleRevokeAccess(a.user_id, a.section_id)}>
                                                        <XCircle size={14} /> Revoke
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {/* ===== FINANCE TAB ===== */}
                {tab === 'finance' && (
                    <div>
                        {/* Finance sub-tabs */}
                        <div style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-5)' }}>
                            <button className={`btn btn-sm ${financeSubTab === 'payments' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setFinanceSubTab('payments')}>
                                <CreditCard size={14} /> Payments ({payments.length})
                            </button>
                            <button className={`btn btn-sm ${financeSubTab === 'plans' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setFinanceSubTab('plans')}>
                                <RefreshCw size={14} /> Monthly plans ({subscriptions.filter(s => subscriptionLive(s)).length})
                            </button>
                            <button className={`btn btn-sm ${financeSubTab === 'coupons' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setFinanceSubTab('coupons')}>
                                <Tag size={14} /> Coupons ({coupons.length})
                            </button>
                        </div>

                        {financeSubTab === 'payments' && (
                            <div>
                                {/* Revenue stats */}
                                <div className="grid grid-4" style={{ marginBottom: 'var(--space-5)' }}>
                                    {(['paid', 'pending', 'failed', 'refunded'] as const).map(s => {
                                        const count = payments.filter(p => p.status === s).length;
                                        const rev = payments.filter(p => p.status === s).reduce((sum, p) => sum + p.amount, 0);
                                        const colors: Record<string, string> = { paid: 'var(--color-success)', pending: 'var(--color-warning)', failed: 'var(--color-danger)', refunded: 'var(--text-tertiary)' };
                                        return (
                                            <div key={s} className="stat-card" style={{ cursor: 'pointer', border: paymentFilter === s ? '1px solid var(--brand-accent)' : undefined }} onClick={() => setPaymentFilter(paymentFilter === s ? 'all' : s)}>
                                                <div className="stat-value" style={{ color: colors[s] }}>{count}</div>
                                                <div className="stat-label" style={{ textTransform: 'capitalize' }}>{s} • €{rev.toFixed(0)}</div>
                                            </div>
                                        );
                                    })}
                                </div>

                                <div className="table-wrapper">
                                    <table>
                                        <thead><tr><th>Date</th><th>Student</th><th>Course / Section</th><th>Amount</th><th>Discount</th><th>Status</th><th>PayPal ID</th></tr></thead>
                                        <tbody>
                                            {filteredPayments.length === 0 ? (
                                                <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-tertiary)', padding: 'var(--space-6)' }}>No payments found</td></tr>
                                            ) : filteredPayments.map(p => (
                                                <tr key={p.id}>
                                                    <td className="text-xs text-secondary">{new Date(p.created_at).toLocaleDateString()}</td>
                                                    <td style={{ maxWidth: 220 }}>
                                                        <StudentCell name={p.student_name} email={p.student_email} userId={p.user_id} />
                                                    </td>
                                                    <td className="text-sm">{p.course_name}<br /><span className="text-xs text-secondary">{p.section_name}</span></td>
                                                    <td style={{ fontWeight: 600 }}>€{Number(p.amount).toFixed(2)}</td>
                                                    <td className="text-xs" style={{ color: 'var(--color-success)' }}>{p.discount_amount > 0 ? `-€${Number(p.discount_amount).toFixed(2)}` : '—'}</td>
                                                    <td>
                                                        <span className={`badge ${p.status === 'paid' ? 'badge-success' : p.status === 'pending' ? 'badge-warning' : 'badge-danger'}`}>
                                                            {p.status === 'paid' ? <CheckCircle size={10} style={{ display: 'inline' }} /> : p.status === 'failed' ? <XCircle size={10} style={{ display: 'inline' }} /> : null} {p.status}
                                                        </span>
                                                    </td>
                                                    <td className="text-xs text-secondary" style={{ maxWidth: 100, overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.paypal_order_id || p.paypal_subscription_id || '—'}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                <p className="text-xs text-secondary" style={{ marginTop: 'var(--space-3)' }}>
                                    Total revenue: <strong>€{totalRevenue.toFixed(2)}</strong> from {payments.filter(p => p.status === 'paid').length} successful payments
                                </p>
                            </div>
                        )}

                        {financeSubTab === 'plans' && (
                            <div>
                                <div className="table-wrapper">
                                    <table>
                                        <thead><tr><th>Started</th><th>Student</th><th>Plan</th><th>Price</th><th>Status</th><th>Renews / ends</th><th>PayPal ID</th></tr></thead>
                                        <tbody>
                                            {subscriptions.length === 0 ? (
                                                <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-tertiary)', padding: 'var(--space-6)' }}>No monthly plans yet</td></tr>
                                            ) : subscriptions.map(s => {
                                                const state = subscriptionState(s);
                                                const label = { renews: 'Active', ends: 'Cancelled', payment: 'Payment failed', ended: 'Ended' }[state];
                                                const badge = { renews: 'badge-success', ends: 'badge-warning', payment: 'badge-danger', ended: '' }[state];
                                                return (
                                                    <tr key={s.id}>
                                                        <td className="text-xs text-secondary">{new Date(s.created_at).toLocaleDateString()}</td>
                                                        <td style={{ maxWidth: 220 }}>
                                                            <StudentCell name={s.student_name} email={s.student_email} userId={s.user_id} />
                                                        </td>
                                                        <td className="text-sm">{PLANS[s.plan]?.name ?? s.plan}</td>
                                                        <td style={{ fontWeight: 600 }}>€{Number(s.price).toFixed(2)}/mo</td>
                                                        <td><span className={`badge ${badge}`}>{label}</span></td>
                                                        <td className="text-xs text-secondary">
                                                            {s.paid_through ? `${state === 'renews' ? 'Renews' : 'Ends'} ${new Date(s.paid_through).toLocaleDateString()}` : '—'}
                                                        </td>
                                                        <td className="text-xs text-secondary" style={{ maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.paypal_subscription_id}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                                <p className="text-xs text-secondary" style={{ marginTop: 'var(--space-3)' }}>
                                    Each monthly payment also appears under Payments and counts in the revenue totals.
                                </p>
                            </div>
                        )}

                        {financeSubTab === 'coupons' && (
                            <div>
                                {/* New coupon form */}
                                <div className="card" style={{ marginBottom: 'var(--space-5)' }}>
                                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)' }}>Create Coupon</h3>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr 1fr auto', gap: 'var(--space-4)', alignItems: 'end' }}>
                                        <div className="input-group">
                                            <label>Code</label>
                                            <input className="input" value={newCoupon.code || ''} onChange={e => setNewCoupon({ ...newCoupon, code: e.target.value.toUpperCase() })} placeholder="SUMMER20" />
                                        </div>
                                        <div className="input-group">
                                            <label>Type</label>
                                            <select className="select" value={newCoupon.type} onChange={e => setNewCoupon({ ...newCoupon, type: e.target.value as 'percentage' | 'fixed' })}>
                                                <option value="percentage">Percentage (%)</option>
                                                <option value="fixed">Fixed (€)</option>
                                            </select>
                                        </div>
                                        <div className="input-group">
                                            <label>Value</label>
                                            <input className="input" type="number" value={newCoupon.value || ''} onChange={e => setNewCoupon({ ...newCoupon, value: parseFloat(e.target.value) || 0 })} placeholder={newCoupon.type === 'percentage' ? '20' : '10'} />
                                        </div>
                                        <div className="input-group">
                                            <label>Max Uses</label>
                                            <input className="input" type="number" value={newCoupon.max_uses || ''} onChange={e => setNewCoupon({ ...newCoupon, max_uses: parseInt(e.target.value) || undefined })} placeholder="Unlimited" />
                                        </div>
                                        <div className="input-group">
                                            <label>Expires</label>
                                            <input className="input" type="date" value={newCoupon.expires_at || ''} onChange={e => setNewCoupon({ ...newCoupon, expires_at: e.target.value || null })} />
                                        </div>
                                        <button className="btn btn-primary btn-sm" onClick={handleSaveCoupon} disabled={savingCoupon || !newCoupon.code}>
                                            {savingCoupon ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Plus size={14} />} Create
                                        </button>
                                    </div>
                                </div>

                                <div className="table-wrapper">
                                    <table>
                                        <thead><tr><th>Code</th><th>Type</th><th>Value</th><th>Used</th><th>Expires</th><th>Status</th><th>Toggle</th></tr></thead>
                                        <tbody>
                                            {coupons.length === 0 ? (
                                                <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-tertiary)', padding: 'var(--space-6)' }}>No coupons yet</td></tr>
                                            ) : coupons.map(c => (
                                                <tr key={c.id}>
                                                    <td style={{ fontWeight: 700, fontFamily: 'monospace', color: 'var(--brand-accent-light)' }}>{c.code}</td>
                                                    <td>{c.type === 'percentage' ? `${c.value}%` : `€${c.value}`}</td>
                                                    <td className="text-secondary">{c.type === 'percentage' ? 'Percent' : 'Fixed'}</td>
                                                    <td className="text-secondary">{c.uses_count}{c.max_uses ? `/${c.max_uses}` : ''}</td>
                                                    <td className="text-xs text-secondary">{c.expires_at ? new Date(c.expires_at).toLocaleDateString() : 'Never'}</td>
                                                    <td><span className={`badge ${c.is_active ? 'badge-success' : 'badge-danger'}`}>{c.is_active ? 'Active' : 'Inactive'}</span></td>
                                                    <td>
                                                        <button className={`btn btn-ghost btn-sm`} onClick={async () => {
                                                            const { error } = await adminToggleCoupon(supabase, c.id, !c.is_active);
                                                            if (error) { addToast(error.message, 'error'); } else {
                                                                setCoupons(await adminGetCoupons(supabase));
                                                            }
                                                        }}>
                                                            {c.is_active ? <XCircle size={14} /> : <CheckCircle size={14} />}
                                                            {c.is_active ? ' Deactivate' : ' Activate'}
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* ===== COURSE EDIT MODAL ===== */}
            {editingCourse && (
                <div className="modal-overlay" onClick={() => setEditingCourse(null)}>
                    <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 500 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-5)' }}>
                            <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>{editingCourseIsNew ? 'New Course' : 'Edit Course'}</h2>
                            <button className="btn btn-ghost btn-sm" onClick={() => setEditingCourse(null)}><X size={16} /></button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)' }}>
                                <div className="input-group">
                                    <label>ID (slug)</label>
                                    {editingCourseIsNew
                                        ? <input className="input" value={editingCourse.id || ''} onChange={e => setEditingCourse({ ...editingCourse, id: e.target.value })} placeholder="e.g. biology" title="Must be different from every other course’s ID. It can’t be changed later." />
                                        : <input className="input" value={editingCourse.id || ''} disabled title="A course’s ID can’t be changed: its pages and lessons use it." />}
                                </div>
                                <div className="input-group"><label>Name</label><input className="input" value={editingCourse.name || ''} onChange={e => setEditingCourse({ ...editingCourse, name: e.target.value })} placeholder="e.g. Biology" /></div>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)' }}>
                                <div className="input-group"><label>Icon (emoji)</label><input className="input" value={editingCourse.icon || ''} onChange={e => setEditingCourse({ ...editingCourse, icon: e.target.value })} placeholder="🧬" /></div>
                                <div className="input-group"><label>Color</label><input className="input" type="color" value={editingCourse.color || '#6D5CE8'} onChange={e => setEditingCourse({ ...editingCourse, color: e.target.value })} /></div>
                            </div>
                            <div className="input-group"><label>Description</label><input className="input" value={editingCourse.description || ''} onChange={e => setEditingCourse({ ...editingCourse, description: e.target.value })} /></div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)' }}>
                                <div className="input-group"><label>Total Lessons</label><input className="input" type="number" value={editingCourse.total_lessons || 0} onChange={e => setEditingCourse({ ...editingCourse, total_lessons: parseInt(e.target.value) || 0 })} /></div>
                                <div className="input-group"><label>Total Questions</label><input className="input" type="number" value={editingCourse.total_questions || 0} onChange={e => setEditingCourse({ ...editingCourse, total_questions: parseInt(e.target.value) || 0 })} /></div>
                            </div>
                        </div>
                        <button className="btn btn-primary" style={{ width: '100%', marginTop: 'var(--space-5)' }} onClick={handleSaveCourse} disabled={savingCourse || !editingCourse.id || !editingCourse.name}>
                            {savingCourse ? <><Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> Saving...</> : <><Save size={16} /> Save Course</>}
                        </button>
                    </div>
                </div>
            )}

            {/* ===== SECTION EDIT MODAL ===== */}
            {editingSection && (
                <div className="modal-overlay" onClick={() => setEditingSection(null)}>
                    <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 480 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-5)' }}>
                            <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>{editingSection.id ? 'Edit Section' : 'New Section'}</h2>
                            <button className="btn btn-ghost btn-sm" onClick={() => setEditingSection(null)}><X size={16} /></button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div className="input-group"><label>Section Name</label><input className="input" value={editingSection.name || ''} onChange={e => setEditingSection({ ...editingSection, name: e.target.value })} placeholder="e.g. Foundations (Month 1)" /></div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 'var(--space-4)' }}>
                                <div className="input-group"><label>Section #</label><input className="input" type="number" value={editingSection.section_number || 1} onChange={e => setEditingSection({ ...editingSection, section_number: parseInt(e.target.value) || 1 })} /></div>
                                <div className="input-group"><label>Price</label><input className="input" type="number" step="0.01" value={editingSection.price || 0} onChange={e => setEditingSection({ ...editingSection, price: parseFloat(e.target.value) || 0 })} /></div>
                                <div className="input-group">
                                    <label>Currency</label>
                                    <select className="select" value={editingSection.currency || 'EUR'} onChange={e => setEditingSection({ ...editingSection, currency: e.target.value })}>
                                        <option value="EUR">EUR</option>
                                        <option value="USD">USD</option>
                                        <option value="GBP">GBP</option>
                                    </select>
                                </div>
                            </div>
                            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', cursor: 'pointer', padding: 'var(--space-3)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)', background: editingSection.includes_memotive ? 'rgba(109, 92, 232,0.1)' : 'transparent' }}>
                                <input type="checkbox" style={{ marginTop: 3 }} checked={!!editingSection.includes_memotive} onChange={e => setEditingSection({ ...editingSection, includes_memotive: e.target.checked })} />
                                <span>
                                    <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, display: 'block' }}>Includes Memotive</span>
                                    <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>Students who buy this section get unlimited flashcards.</span>
                                </span>
                            </label>
                            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', cursor: 'pointer', padding: 'var(--space-3)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)', background: editingSection.includes_notive ? 'rgba(109, 92, 232,0.1)' : 'transparent' }}>
                                <input type="checkbox" style={{ marginTop: 3 }} checked={!!editingSection.includes_notive} onChange={e => setEditingSection({ ...editingSection, includes_notive: e.target.checked })} />
                                <span>
                                    <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, display: 'block' }}>Includes Notive</span>
                                    <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>Students who buy this section get unlimited notes. If their access ends, their notebook becomes read-only.</span>
                                </span>
                            </label>
                            {/* Module assignment */}
                            <div>
                                <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', display: 'block', marginBottom: 'var(--space-2)' }}>Assign Modules</label>
                                <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)', padding: 'var(--space-2)' }}>
                                    {selectedCourse?.modules.map(mod => {
                                        const isAssigned = (editingSection.moduleIds || []).includes(mod.id);
                                        return (
                                            <label key={mod.id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', padding: 'var(--space-2)', cursor: 'pointer', borderRadius: 'var(--radius-sm)', background: isAssigned ? 'rgba(109, 92, 232,0.1)' : 'transparent' }}>
                                                <input type="checkbox" checked={isAssigned} onChange={() => {
                                                    const current = editingSection.moduleIds || [];
                                                    const updated = isAssigned ? current.filter(id => id !== mod.id) : [...current, mod.id];
                                                    setEditingSection({ ...editingSection, moduleIds: updated });
                                                }} />
                                                <span style={{ fontSize: 'var(--fs-sm)' }}>{mod.name}</span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                        <button className="btn btn-primary" style={{ width: '100%', marginTop: 'var(--space-5)' }} onClick={async () => {
                            await handleSaveSection(editingSection.moduleIds);
                        }} disabled={savingSection || !editingSection.name}>
                            {savingSection ? <><Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> Saving...</> : <><Save size={16} /> Save Section</>}
                        </button>
                    </div>
                </div>
            )}

            {cardsOpen && (
                <PreparedCardsModal questions={questions} courses={courses} subjects={qSubjects} topics={qTopics} onClose={() => setCardsOpen(false)} />
            )}

            {/* ===== QUESTION EDIT MODAL ===== */}
            {editingQuestion && (
                <div className="modal-overlay" onClick={() => setEditingQuestion(null)}>
                    <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 600, maxHeight: '90vh', overflowY: 'auto' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-5)' }}>
                            <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>{editingQuestion.id ? 'Edit Question' : 'New Question'}</h2>
                            <button className="btn btn-ghost btn-sm" onClick={() => setEditingQuestion(null)}><X size={16} /></button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div className="input-group"><label>ID</label><input className="input" value={editingQuestion.id || ''} onChange={e => setEditingQuestion({ ...editingQuestion, id: e.target.value })} placeholder="e.g. bio-gen-q99" /></div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)' }}>
                                <div className="input-group">
                                    <label>Course</label>
                                    {/* Quizzes and topics belong to one course, so changing course clears both. */}
                                    <select className="select" value={editingQuestion.subject || ''} onChange={e => setEditingQuestion({ ...editingQuestion, subject: e.target.value, lesson_id: null, topic_id: null })}>
                                        <option value="">Select...</option>
                                        {/* Subjects are driven by the actual courses — a question's subject
                                            must match a course name for that course's quizzes to find it.
                                            Keep the question's current subject as an option too, so editing
                                            a legacy question whose subject is no longer a course still shows it. */}
                                        {Array.from(new Set([
                                            ...courses.map(c => c.name),
                                            ...(editingQuestion.subject ? [editingQuestion.subject] : []),
                                        ])).map(s => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                </div>
                                <div className="input-group">
                                    <label htmlFor="q-topic">Subject › Topic</label>
                                    <TopicSelect
                                        id="q-topic"
                                        courseId={courses.find(c => c.name === editingQuestion.subject)?.id}
                                        subjects={qSubjects}
                                        topics={qTopics}
                                        value={editingQuestion.topic_id}
                                        onChange={topicId => setEditingQuestion({ ...editingQuestion, topic_id: topicId })}
                                    />
                                    <span className="text-xs text-secondary" style={{ marginTop: 4 }}>
                                        Students pick topics in Create Test. Add topics under Subjects &amp; Topics.
                                    </span>
                                </div>
                            </div>
                            <div className="input-group">
                                <label htmlFor="q-quiz">Module › Quiz</label>
                                <QuizSelect
                                    id="q-quiz"
                                    places={places}
                                    courseName={editingQuestion.subject || ''}
                                    value={editingQuestion.lesson_id}
                                    onChange={lessonId => setEditingQuestion({ ...editingQuestion, lesson_id: lessonId })}
                                />
                                <span className="text-xs text-secondary" style={{ marginTop: 4 }}>
                                    {editingQuestion.subject
                                        ? 'Every question is also in its course bank, used by Create Test.'
                                        : 'Choose a course first.'}
                                </span>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 'var(--space-4)' }}>
                                <div className="input-group">
                                    <label>Difficulty</label>
                                    <select className="select" value={editingQuestion.difficulty || 'medium'} onChange={e => setEditingQuestion({ ...editingQuestion, difficulty: e.target.value as 'easy' | 'medium' | 'hard' })}>
                                        {DIFFICULTIES.map(d => <option key={d} value={d}>{DIFFICULTY_LABELS[d]}</option>)}
                                    </select>
                                </div>
                                <div className="input-group">
                                    <label>Source</label>
                                    <select className="select" value={editingQuestion.source || 'locomotive-original'} onChange={e => setEditingQuestion({ ...editingQuestion, source: e.target.value as QuestionRow['source'] })}>
                                        <option value="official-imat">Official IMAT</option>
                                        <option value="locomotive-original">LOCOMOTIVE</option>
                                        <option value="italian-medical">Italian Medical</option>
                                    </select>
                                </div>
                                <div className="input-group"><label>Year</label><input className="input" type="number" value={editingQuestion.year || ''} onChange={e => setEditingQuestion({ ...editingQuestion, year: e.target.value ? parseInt(e.target.value) : null })} placeholder="2024" /></div>
                            </div>
                            <div className="input-group">
                                <label>Question Stem</label>
                                <RichTextToolbar
                                    textareaRef={stemRef}
                                    value={editingQuestion.stem || ''}
                                    onChange={val => setEditingQuestion({ ...editingQuestion, stem: val })}
                                    onImageUpload={handleQuestionImageUpload}
                                />
                                <textarea
                                    ref={stemRef}
                                    className="input"
                                    rows={4}
                                    value={editingQuestion.stem || ''}
                                    onChange={e => setEditingQuestion({ ...editingQuestion, stem: e.target.value })}
                                    placeholder="Write the question here... Use **bold**, *italic*, $LaTeX$, ^{sup}, _{sub}"
                                    style={{ resize: 'vertical', fontFamily: 'inherit', borderRadius: '0 0 var(--radius-md) var(--radius-md)' }}
                                />
                                {editingQuestion.stem && (
                                    <div style={{ padding: 'var(--space-3)', background: 'var(--bg-glass)', border: '1px solid var(--border-primary)', borderTop: 'none', borderRadius: '0 0 var(--radius-md) var(--radius-md)', fontSize: 'var(--fs-sm)', lineHeight: 1.6 }}>
                                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-tertiary)', display: 'block', marginBottom: 'var(--space-1)' }}>Preview:</span>
                                        <RichTextPreview text={editingQuestion.stem} />
                                    </div>
                                )}
                            </div>
                            {/* Question image */}
                            {editingQuestion.image_url && (
                                <div style={{ padding: 'var(--space-3)', background: 'var(--bg-glass)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)', marginBottom: 'var(--space-2)' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-2)' }}>
                                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-tertiary)' }}><ImageIcon size={12} style={{ display: 'inline', verticalAlign: 'middle' }} /> Attached Image</span>
                                        <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--color-danger)', fontSize: 'var(--fs-xs)' }} onClick={() => setEditingQuestion({ ...editingQuestion, image_url: null })}>Remove</button>
                                    </div>
                                    <img src={editingQuestion.image_url} alt="Question diagram" style={{ maxWidth: '100%', maxHeight: 200, borderRadius: 'var(--radius-sm)', objectFit: 'contain' }} />
                                </div>
                            )}
                            <div>
                                <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', marginBottom: 'var(--space-2)', display: 'block' }}>Options (click letter = correct)</label>
                                {(editingQuestion.options || ['', '', '', '', '']).map((opt, i) => {
                                    const optStr = typeof opt === 'string' ? opt : '';
                                    return (
                                    <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                                        <button onClick={() => setEditingQuestion({ ...editingQuestion, correct_answer: i })} style={{ width: 28, height: 28, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: editingQuestion.correct_answer === i ? 'var(--color-success)' : 'var(--bg-glass)', border: `1px solid ${editingQuestion.correct_answer === i ? 'var(--color-success)' : 'var(--border-primary)'}`, color: editingQuestion.correct_answer === i ? 'white' : 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--fs-xs)', fontWeight: 600 }}>
                                            {String.fromCharCode(65 + i)}
                                        </button>
                                        <div style={{ flex: 1 }}>
                                            <input className="input" value={optStr} onChange={e => { const newOpts = [...(editingQuestion.options || ['', '', '', '', ''])]; newOpts[i] = e.target.value; setEditingQuestion({ ...editingQuestion, options: newOpts }); }} placeholder={`Option ${String.fromCharCode(65 + i)} — supports $math$`} style={{ width: '100%' }} />
                                            {optStr.includes('$') && (
                                                <div style={{ padding: '4px 8px', marginTop: 4, background: 'var(--bg-glass)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-sm)', fontSize: 'var(--fs-sm)' }}>
                                                    <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-tertiary)', marginRight: 6 }}>Preview:</span>
                                                    <RichTextPreview text={optStr} />
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                    );
                                })}
                            </div>
                            <div className="input-group">
                                <label>Explanation</label>
                                <RichTextToolbar
                                    textareaRef={explanationRef}
                                    value={editingQuestion.explanation || ''}
                                    onChange={val => setEditingQuestion({ ...editingQuestion, explanation: val })}
                                    onImageUpload={handleQuestionImageUpload}
                                />
                                <textarea
                                    ref={explanationRef}
                                    className="input"
                                    rows={2}
                                    value={editingQuestion.explanation || ''}
                                    onChange={e => setEditingQuestion({ ...editingQuestion, explanation: e.target.value })}
                                    style={{ resize: 'vertical', fontFamily: 'inherit', borderRadius: '0 0 var(--radius-md) var(--radius-md)' }}
                                />
                            </div>
                            <QuestionCardFields ref={cardFieldsRef} questionId={editingQuestion.id || ''} explanation={editingQuestion.explanation || ''} />
                            <QuestionNoteField ref={noteFieldRef} questionId={editingQuestion.id || ''} explanation={editingQuestion.explanation || ''} />
                        </div>
                        <button className="btn btn-primary" style={{ width: '100%', marginTop: 'var(--space-5)' }} onClick={handleSaveQuestion} disabled={savingQuestion || !editingQuestion.id || !editingQuestion.stem}>
                            {savingQuestion ? <><Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> Saving...</> : <><Save size={16} /> Save Question</>}
                        </button>
                    </div>
                </div>
            )}

            {/* ===== ANALYTICS TAB ===== */}
            {tab === 'analytics' && canSeeTab('analytics') && (
                <div>
                    {analyticsLoading ? (
                        <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-12)' }}>
                            <Loader2 size={32} style={{ animation: 'spin 1s linear infinite', color: 'var(--text-tertiary)' }} />
                        </div>
                    ) : (
                        <>
                            {/* Platform KPIs */}
                            {platformStats && (
                                <div className="grid grid-4" style={{ marginBottom: 'var(--space-6)', gap: 'var(--space-4)' }}>
                                    {[
                                        { label: 'Total Students', value: platformStats.totalStudents, icon: <Users size={18} />, color: '#A99DFF' },
                                        { label: 'Active This Week', value: platformStats.activeStudents, icon: <Activity size={18} />, color: '#34d399' },
                                        { label: 'Avg Score %', value: `${platformStats.avgScore}%`, icon: <Award size={18} />, color: '#f59e0b' },
                                        { label: 'Avg Correct Rate', value: `${platformStats.avgCorrectRate}%`, icon: <TrendingUp size={18} />, color: '#a78bfa' },
                                        { label: 'Total Tests Taken', value: platformStats.totalTests, icon: <BarChart2 size={18} />, color: '#fb7185' },
                                        { label: 'Topics Completed', value: platformStats.totalTopicsCompleted, icon: <CheckCircle size={18} />, color: '#34d399' },
                                    ].map(({ label, value, icon, color }) => (
                                        <div key={label} className="stat-card">
                                            <div className="stat-icon" style={{ background: `${color}22`, color }}>{icon}</div>
                                            <div className="stat-value">{value}</div>
                                            <div className="stat-label">{label}</div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-6)', marginBottom: 'var(--space-6)' }}>
                                {/* Subject Performance */}
                                <div className="card">
                                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-5)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <BarChart2 size={18} /> Subject Performance
                                    </h3>
                                    {subjectPerf.length === 0 ? (
                                        <p className="text-secondary text-sm">No test data yet.</p>
                                    ) : (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                                            {subjectPerf.map(s => {
                                                const rate = s.avgCorrectRate;
                                                const barColor = rate >= 70 ? '#34d399' : rate >= 50 ? '#f59e0b' : '#fb7185';
                                                return (
                                                    <div key={s.subject}>
                                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-1)' }}>
                                                            <span style={{ fontWeight: 600, fontSize: 'var(--fs-sm)' }}>{s.subject}</span>
                                                            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-tertiary)' }}>
                                                                {s.avgCorrectRate}% correct · {s.totalTests} tests
                                                            </span>
                                                        </div>
                                                        <div className="progress-bar" style={{ height: 8 }}>
                                                            <div className="progress-bar-fill" style={{ width: `${s.avgCorrectRate}%`, background: barColor, transition: 'width 0.6s ease' }} />
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>

                                {/* Student Roster */}
                                <div className="card" style={{ overflow: 'hidden' }}>
                                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <Users size={18} /> Student Roster
                                    </h3>
                                    <div style={{ overflowX: 'auto', maxHeight: 350, overflowY: 'auto' }}>
                                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-xs)' }}>
                                            <thead>
                                                <tr style={{ borderBottom: '1px solid var(--border-primary)' }}>
                                                    {['Student', 'Tests', 'Avg Score', 'Correct%', 'Streak', 'Last Test'].map(h => (
                                                        <th key={h} style={{ padding: 'var(--space-2)', textAlign: 'left', color: 'var(--text-tertiary)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {studentRoster.length === 0 ? (
                                                    <tr><td colSpan={6} style={{ textAlign: 'center', padding: 'var(--space-6)', color: 'var(--text-tertiary)' }}>No students yet.</td></tr>
                                                ) : studentRoster.map(s => (
                                                    <tr key={s.userId} style={{ borderBottom: '1px solid var(--border-primary)' }}>
                                                        <td style={{ padding: 'var(--space-2)' }}>
                                                            <div style={{ fontWeight: 600 }}>{s.firstName} {s.lastName}</div>
                                                            <div style={{ color: 'var(--text-tertiary)', fontSize: 10 }}>{s.email}</div>
                                                        </td>
                                                        <td style={{ padding: 'var(--space-2)', textAlign: 'center' }}>{s.totalTests}</td>
                                                        <td style={{ padding: 'var(--space-2)', textAlign: 'center', color: s.avgScore >= 60 ? '#34d399' : '#fb7185', fontWeight: 600 }}>{s.avgScore}%</td>
                                                        <td style={{ padding: 'var(--space-2)', textAlign: 'center' }}>{s.avgCorrectRate}%</td>
                                                        <td style={{ padding: 'var(--space-2)', textAlign: 'center' }}>🔥 {s.studyStreak}</td>
                                                        <td style={{ padding: 'var(--space-2)', color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
                                                            {s.lastTestDate ? new Date(s.lastTestDate).toLocaleDateString() : '—'}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </div>

                            {/* Question Analytics */}
                            <div className="card">
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <HelpCircle size={18} /> Question Intelligence
                                    </h3>
                                    <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                        {(['hardest', 'easiest', 'mostAttempted'] as const).map(s => (
                                            <button key={s} className={`btn btn-sm ${qSortBy === s ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setQSortBy(s)}>
                                                {s === 'hardest' ? <><TrendingDown size={12} /> Hardest</> : s === 'easiest' ? <><TrendingUp size={12} /> Easiest</> : <><Activity size={12} /> Most Attempted</>}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                {questionAnalytics.length === 0 ? (
                                    <p className="text-secondary text-sm">No answer data yet — questions appear here once students take tests.</p>
                                ) : (
                                    <div className="table-wrapper">
                                        <table>
                                            <thead>
                                                <tr>
                                                    <th>Subject</th>
                                                    <th>Topic</th>
                                                    <th style={{ maxWidth: 280 }}>Question</th>
                                                    <th>Difficulty</th>
                                                    <th>Attempts</th>
                                                    <th>Success Rate</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {questionAnalytics.map(q => {
                                                    const rateColor = q.successRate >= 70 ? '#34d399' : q.successRate >= 40 ? '#f59e0b' : '#fb7185';
                                                    return (
                                                        <tr key={q.id}>
                                                            <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{q.subject}</td>
                                                            <td className="text-secondary text-sm">{q.topic}</td>
                                                            <td style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--fs-xs)' }}>{toPlainText(q.stem)}</td>
                                                            <td><span className={`badge ${q.difficulty === 'easy' ? 'badge-success' : q.difficulty === 'hard' ? 'badge-danger' : ''}`}>{difficultyLabel(q.difficulty)}</span></td>
                                                            <td style={{ textAlign: 'center' }}>{q.totalAttempts}</td>
                                                            <td>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                                    <div className="progress-bar" style={{ width: 60, height: 6 }}>
                                                                        <div className="progress-bar-fill" style={{ width: `${q.successRate}%`, background: rateColor }} />
                                                                    </div>
                                                                    <span style={{ fontWeight: 700, color: rateColor, fontSize: 'var(--fs-xs)' }}>{q.successRate}%</span>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>
                        </>
                    )}
                </div>
            )}
            {/* ===== TEAM TAB ===== */}
            {/* ===== NOTES TAB (Notive usage; counts only, never note text) ===== */}
            {tab === 'notive' && canSeeTab('notive') && userRole && (
                <NotiveAdmin role={userRole} toast={addToast} />
            )}
            {/* ===== USERS TAB (super admins) ===== */}
            {tab === 'users' && canSeeTab('users') && user && (
                <UsersTab
                    supabase={supabase}
                    currentUserId={user.id}
                    toast={addToast}
                    onDeleted={gone => {
                        // Their rows are gone from the database; drop them from the other tabs too.
                        const email = gone.email?.toLowerCase();
                        setStudentAccess(prev => prev.filter(a => a.user_id !== gone.id));
                        setPayments(prev => prev.filter(p => p.user_id !== gone.id));
                        setSupportMessages(prev => prev.filter(m => m.user_id !== gone.id && (!email || m.email.toLowerCase() !== email)));
                    }}
                />
            )}

            {tab === 'team' && canSeeTab('team') && (
                <div>
                    {/* Role assignment form */}
                    <div className="card" style={{ marginBottom: 'var(--space-5)' }}>
                        <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                            <UserCog size={18} /> Assign Admin Role
                        </h3>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            {/* Step 1: Find user by email */}
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 'var(--space-3)', alignItems: 'end' }}>
                                <div className="input-group">
                                    <label>User Email</label>
                                    <input
                                        className="input"
                                        value={teamEmail}
                                        onChange={e => { setTeamEmail(e.target.value); setTeamSearchResult(null); }}
                                        placeholder="Enter user's email address"
                                        onKeyDown={e => e.key === 'Enter' && teamEmail.trim() && (async () => {
                                            setTeamSearching(true);
                                            const r = await adminFindUserByEmail(supabase, teamEmail);

                                            setTeamSearchResult(r);
                                            setTeamSearching(false);
                                            if (!r) addToast('User not found with that email', 'error');
                                        })()}
                                    />
                                </div>
                                <button
                                    className="btn btn-secondary btn-sm"
                                    disabled={!teamEmail.trim() || teamSearching}
                                    onClick={async () => {
                                        setTeamSearching(true);
                                        const r = await adminFindUserByEmail(supabase, teamEmail);

                                        setTeamSearchResult(r);
                                        setTeamSearching(false);
                                        if (!r) addToast('User not found with that email', 'error');
                                    }}
                                >
                                    {teamSearching ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Search size={14} />}
                                    Find User
                                </button>
                            </div>

                            {/* Step 2: Found user — assign role */}
                            {teamSearchResult && (
                                <div style={{
                                    padding: 'var(--space-4)', background: 'rgba(16,185,129,0.06)',
                                    border: '1px solid rgba(16,185,129,0.2)', borderRadius: 'var(--radius-md)',
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-3)' }}>
                                        <CheckCircle size={16} style={{ color: 'var(--color-success)' }} />
                                        <div>
                                            <div style={{ fontWeight: 600, fontSize: 'var(--fs-sm)' }}>
                                                {teamSearchResult.first_name || ''} {teamSearchResult.last_name || ''}
                                            </div>
                                            <div className="text-xs text-secondary">{teamSearchResult.email}</div>
                                        </div>
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 'var(--space-3)', alignItems: 'end' }}>
                                        <div className="input-group">
                                            <label>Role</label>
                                            <select className="select" value={teamRole} onChange={e => setTeamRole(e.target.value as AdminRole)}>
                                                {(Object.keys(ADMIN_ROLE_LABELS) as AdminRole[]).map(r => (
                                                    <option key={r} value={r}>{ADMIN_ROLE_LABELS[r]}</option>
                                                ))}
                                            </select>
                                        </div>
                                        <button
                                            className="btn btn-primary btn-sm"
                                            disabled={teamSaving}
                                            onClick={async () => {
                                                setTeamSaving(true);
                                                const { error } = await adminSetUserRole(supabase, teamSearchResult.id, teamRole);

                                                if (error) { addToast(error.message, 'error'); }
                                                else {
                                                    addToast(`${ADMIN_ROLE_LABELS[teamRole]} role assigned!`, 'success');
                                                    setTeamEmail('');
                                                    setTeamSearchResult(null);
                                                    setTeamMembers(await adminGetTeamMembers(supabase));

                                                }
                                                setTeamSaving(false);
                                            }}
                                        >
                                            {teamSaving ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Shield size={14} />}
                                            Assign Role
                                        </button>
                                    </div>
                                    <p className="text-xs text-secondary" style={{ marginTop: 'var(--space-2)' }}>
                                        {ADMIN_ROLE_DESCRIPTIONS[teamRole]}
                                    </p>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Role reference */}
                    <div className="card" style={{ marginBottom: 'var(--space-5)' }}>
                        <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                            <Shield size={18} /> Role Permissions
                        </h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 'var(--space-3)' }}>
                            {(Object.keys(ADMIN_ROLE_LABELS) as AdminRole[]).map(r => (
                                <div key={r} style={{
                                    padding: 'var(--space-4)', background: 'var(--bg-glass)',
                                    border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)',
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                                        <Crown size={14} style={{ color: r === 'super_admin' ? '#f59e0b' : 'var(--brand-accent-light)' }} />
                                        <span style={{ fontWeight: 600, fontSize: 'var(--fs-sm)' }}>{ADMIN_ROLE_LABELS[r]}</span>
                                    </div>
                                    <p className="text-xs text-secondary" style={{ marginBottom: 'var(--space-2)' }}>
                                        {ADMIN_ROLE_DESCRIPTIONS[r]}
                                    </p>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
                                        {ROLE_PERMISSIONS[r].map(p => (
                                            <span key={p} className="badge badge-accent" style={{ fontSize: 9, textTransform: 'capitalize' }}>{p}</span>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Team members list */}
                    <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                        <Users size={18} /> Team Members ({teamMembers.length})
                    </h3>
                    {teamMembers.length === 0 ? (
                        <div className="card" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--text-tertiary)' }}>
                            <Users size={32} style={{ margin: '0 auto var(--space-3)', opacity: 0.3 }} />
                            <p>No team members yet. Assign roles above.</p>
                        </div>
                    ) : (
                        <div className="table-wrapper">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Member</th>
                                        <th>Email</th>
                                        <th>Role</th>
                                        <th>Access</th>
                                        <th>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {teamMembers.map(m => (
                                        <tr key={m.id}>
                                            <td style={{ fontWeight: 500 }}>
                                                {m.first_name || ''} {m.last_name || ''}
                                                {m.id === profile?.id && (
                                                    <span className="badge badge-accent" style={{ marginLeft: 'var(--space-2)', fontSize: 9 }}>You</span>
                                                )}
                                            </td>
                                            <td className="text-sm text-secondary">{m.email}</td>
                                            <td>
                                                <span className="badge" style={{
                                                    background: m.admin_role === 'super_admin' ? 'rgba(245,158,11,0.15)' : 'rgba(109, 92, 232,0.15)',
                                                    color: m.admin_role === 'super_admin' ? 'var(--color-warning-light)' : 'var(--brand-accent-light)',
                                                }}>
                                                    {m.admin_role === 'super_admin' && <Crown size={10} style={{ display: 'inline', marginRight: 2 }} />}
                                                    {ADMIN_ROLE_LABELS[m.admin_role]}
                                                </span>
                                            </td>
                                            <td className="text-xs text-secondary">
                                                {ROLE_PERMISSIONS[m.admin_role]?.join(', ')}
                                            </td>
                                            <td>
                                                {m.id !== profile?.id && (
                                                    <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                                        <select
                                                            className="select"
                                                            value={m.admin_role}
                                                            style={{ padding: '4px 8px', fontSize: 'var(--fs-xs)', minWidth: 120 }}
                                                            onChange={async (e) => {
                                                                const newRole = e.target.value as AdminRole;
                                                                const { error } = await adminSetUserRole(supabase, m.id, newRole);

                                                                if (error) { addToast(error.message, 'error'); }
                                                                else {
                                                                    addToast(`Role updated to ${ADMIN_ROLE_LABELS[newRole]}`, 'success');
                                                                    setTeamMembers(await adminGetTeamMembers(supabase));

                                                                }
                                                            }}
                                                        >
                                                            {(Object.keys(ADMIN_ROLE_LABELS) as AdminRole[]).map(r => (
                                                                <option key={r} value={r}>{ADMIN_ROLE_LABELS[r]}</option>
                                                            ))}
                                                        </select>
                                                        <button
                                                            className="btn btn-ghost btn-sm"
                                                            style={{ color: 'var(--color-danger)' }}
                                                            onClick={async () => {
                                                                if (!confirm(`Remove admin access for ${m.email}?`)) return;
                                                                const { error } = await adminRemoveUserRole(supabase, m.id);
                                                                if (error) { addToast(error.message, 'error'); }
                                                                else {
                                                                    addToast('Admin access removed', 'info');
                                                                    setTeamMembers(await adminGetTeamMembers(supabase));
                                                                }
                                                            }}
                                                        >
                                                            <XCircle size={14} /> Remove
                                                        </button>
                                                    </div>
                                                )}
                                                {m.id === profile?.id && (
                                                    <span className="text-xs text-secondary">Cannot modify own role</span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}

            {/* ===== NOTIFICATIONS TAB ===== */}
            {tab === 'notifications' && (
                <div>
                    <div className="card" style={{ maxWidth: 600, margin: '0 auto' }}>
                        <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                            <Bell size={18} /> Send Notification
                        </h3>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div className="input-group">
                                <label>Target User</label>
                                <select className="select" value={notificationPayload.targetUserId} onChange={e => setNotificationPayload({ ...notificationPayload, targetUserId: e.target.value })}>
                                    <option value="all">Broadcast to All Users</option>
                                    <option value="specific">Specific User (Requires ID setup)</option>
                                </select>
                            </div>
                            {notificationPayload.targetUserId !== 'all' && (
                                <div className="input-group">
                                    <label>Specific User ID</label>
                                    <input className="input" placeholder="Paste user UUID here" value={notificationPayload.targetUserId === 'specific' ? '' : notificationPayload.targetUserId} onChange={e => setNotificationPayload({ ...notificationPayload, targetUserId: e.target.value })} />
                                </div>
                            )}
                            <div className="input-group">
                                <label>Notification Type</label>
                                <select className="select" value={notificationPayload.type} onChange={e => setNotificationPayload({ ...notificationPayload, type: e.target.value })}>
                                    <option value="system">System Announcement</option>
                                    <option value="course">Course Update</option>
                                    <option value="payment">Payment Alert</option>
                                    <option value="promotional">Promotional</option>
                                </select>
                            </div>
                            <div className="input-group">
                                <label>Title</label>
                                <input className="input" placeholder="e.g. New Biology Module Released!" value={notificationPayload.title} onChange={e => setNotificationPayload({ ...notificationPayload, title: e.target.value })} />
                            </div>
                            <div className="input-group">
                                <label>Message</label>
                                <textarea className="input" rows={4} placeholder="Write your notification message here..." value={notificationPayload.message} onChange={e => setNotificationPayload({ ...notificationPayload, message: e.target.value })} />
                            </div>
                            <div className="input-group">
                                <label>Action Link (Optional)</label>
                                <input className="input" placeholder="e.g. /courses/biology" value={notificationPayload.link} onChange={e => setNotificationPayload({ ...notificationPayload, link: e.target.value })} />
                            </div>
                            <button className="btn btn-primary" style={{ width: '100%', marginTop: 'var(--space-2)' }} onClick={handleSendNotification} disabled={sendingNotification || !notificationPayload.title || !notificationPayload.message}>
                                {sendingNotification ? <><Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> Sending...</> : <><Send size={16} /> Send Notification</>}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ===== SUPPORT TAB ===== */}
            {tab === 'support' && canSeeTab('support') && (
                <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-5)', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                        <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                            {(['open', 'all'] as const).map(f => (
                                <button key={f} className={`btn btn-sm ${supportFilter === f ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSupportFilter(f)}>
                                    {f === 'open' ? 'Open' : 'All'}
                                </button>
                            ))}
                        </div>
                        <span className="text-sm text-secondary">
                            {supportMessages.filter(m => m.status === 'open').length} open · {supportMessages.length} total
                        </span>
                    </div>

                    {(() => {
                        const visible = supportMessages.filter(m => supportFilter === 'all' || m.status === 'open');
                        if (visible.length === 0) {
                            return (
                                <div className="card" style={{ textAlign: 'center', padding: 'var(--space-8)' }}>
                                    <MessageSquare size={32} style={{ color: 'var(--text-tertiary)', marginBottom: 'var(--space-3)' }} />
                                    <p className="text-secondary">{supportFilter === 'open' ? 'No open messages — all caught up! 🎉' : 'No support messages yet.'}</p>
                                </div>
                            );
                        }
                        return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                                {visible.map(m => {
                                    const name = [m.first_name, m.last_name].filter(Boolean).join(' ') || 'Anonymous';
                                    return (
                                        <div key={m.id} className="card" style={{ opacity: m.status === 'resolved' ? 0.65 : 1 }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-3)', flexWrap: 'wrap', marginBottom: 'var(--space-2)' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                                                    <span className="badge badge-accent">{m.subject}</span>
                                                    <span className={`badge ${m.status === 'open' ? 'badge-warning' : 'badge-success'}`}>{m.status}</span>
                                                </div>
                                                <span className="text-xs text-secondary">{new Date(m.created_at).toLocaleString()}</span>
                                            </div>
                                            <div style={{ fontWeight: 600, fontSize: 'var(--fs-sm)', marginBottom: 2 }}>{name}</div>
                                            <div className="text-xs text-secondary" style={{ marginBottom: 'var(--space-3)' }}>{m.email}</div>
                                            <p style={{ fontSize: 'var(--fs-sm)', whiteSpace: 'pre-wrap', marginBottom: 'var(--space-4)' }}>{m.message}</p>
                                            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                                                <button
                                                    className={`btn btn-sm ${replyMenuFor === m.id ? 'btn-primary' : 'btn-secondary'}`}
                                                    onClick={() => setReplyMenuFor(replyMenuFor === m.id ? null : m.id)}
                                                    aria-expanded={replyMenuFor === m.id}
                                                >
                                                    <Mail size={14} /> Reply
                                                </button>
                                                <button
                                                    className={`btn btn-sm ${m.status === 'open' ? 'btn-primary' : 'btn-ghost'}`}
                                                    disabled={updatingSupportId === m.id}
                                                    onClick={async () => {
                                                        const next = m.status === 'open' ? 'resolved' : 'open';
                                                        setUpdatingSupportId(m.id);
                                                        const { error } = await adminUpdateSupportMessageStatus(supabase, m.id, next);
                                                        setUpdatingSupportId(null);
                                                        if (error) { addToast('Could not update status.', 'error'); return; }
                                                        setSupportMessages(prev => prev.map(x => x.id === m.id ? { ...x, status: next, resolved_at: next === 'resolved' ? new Date().toISOString() : null } : x));
                                                        addToast(next === 'resolved' ? 'Marked resolved.' : 'Reopened.', 'success');
                                                    }}
                                                >
                                                    {updatingSupportId === m.id ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : (m.status === 'open' ? <><CheckCircle size={14} /> Mark resolved</> : 'Reopen')}
                                                </button>
                                            </div>
                                            {replyMenuFor === m.id && (() => {
                                                const links = supportReplyLinks(m);
                                                const close = () => setReplyMenuFor(null);
                                                return (
                                                    <div style={{ marginTop: 'var(--space-3)', padding: 'var(--space-3)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)', background: 'var(--bg-glass)' }}>
                                                        <div className="text-xs text-secondary" style={{ marginBottom: 'var(--space-2)' }}>Reply to {m.email} with:</div>
                                                        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                                                            <a className="btn btn-secondary btn-sm" href={links.gmail} target="_blank" rel="noopener noreferrer" onClick={close}>Gmail</a>
                                                            <a className="btn btn-secondary btn-sm" href={links.outlook} target="_blank" rel="noopener noreferrer" onClick={close}>Outlook (web)</a>
                                                            <a className="btn btn-secondary btn-sm" href={links.mailApp} onClick={close}>Mail app</a>
                                                            <button
                                                                className="btn btn-ghost btn-sm"
                                                                onClick={() => navigator.clipboard.writeText(m.email).then(
                                                                    () => { addToast(`Copied ${m.email}`, 'success'); close(); },
                                                                    () => addToast('Couldn’t copy. Select the email address above instead.', 'error'),
                                                                )}
                                                            >
                                                                Copy address
                                                            </button>
                                                        </div>
                                                        <div className="text-xs text-secondary" style={{ marginTop: 'var(--space-2)' }}>
                                                            Gmail and Outlook open in a new tab with the reply started. <strong>Mail app</strong> uses this computer’s email program (e.g. Outlook on Windows), if one is set up.
                                                        </div>
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    );
                                })}
                            </div>
                        );
                    })()}
                </div>
            )}

            {/* ===== SUBJECTS & TOPICS MODAL ===== */}
            {taxonomyOpen && (() => {
                const course = courses.find(c => c.id === taxonomyCourseId);
                const subjects = qSubjects.filter(s => s.course_id === course?.id);
                const countFor = (topicIds: string[]) => questions.filter(q => q.topic_id && topicIds.includes(q.topic_id)).length;
                const untagged = course ? questions.filter(q => q.subject === course.name && !topicById.has(q.topic_id ?? '')).length : 0;
                return (
                    <div className="modal-overlay" onClick={() => setTaxonomyOpen(false)}>
                        <div className="modal" role="dialog" aria-label="Subjects and topics" onClick={e => e.stopPropagation()} style={{ maxWidth: 640, maxHeight: '90vh', overflowY: 'auto' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)' }}>
                                <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>Subjects &amp; Topics</h2>
                                <button className="btn btn-ghost btn-sm" onClick={() => setTaxonomyOpen(false)} aria-label="Close"><X size={16} /></button>
                            </div>
                            <div className="input-group" style={{ marginBottom: 'var(--space-3)' }}>
                                <label htmlFor="tax-course">Course</label>
                                <select id="tax-course" className="select" value={taxonomyCourseId} onChange={e => setTaxonomyCourseId(e.target.value)}>
                                    {courses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </select>
                            </div>
                            <p className="text-xs text-secondary" style={{ marginBottom: 'var(--space-4)' }}>
                                Students pick from these in Create Test (Course › Subject › Topic); empty topics stay hidden from them.
                                The subjects also group the lessons in each study block (Courses › Structure).
                                Drag the <GripVertical size={12} style={{ display: 'inline', verticalAlign: 'middle' }} /> handles to reorder subjects, or topics within a subject.
                                Deleting a subject or topic never deletes questions or lessons: questions stay in the course without a topic, lessons stay in their study block without a subject.
                                {untagged > 0 && <> {plural(untagged)} in {course?.name} {untagged === 1 ? 'has' : 'have'} no topic yet.</>}
                            </p>
                            {course && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                                    {subjects.map(s => {
                                        const topics = qTopics.filter(t => t.subject_id === s.id);
                                        return (
                                            <div key={s.id} {...drag.target(['subject'], s.id, (d, spot) => handleReorderSubjects(course.id, d.id, spot))} style={{ border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', background: 'var(--bg-card)' }}>
                                                <TaxonomyRow
                                                    key={`${s.id}:${s.name}`}
                                                    strong
                                                    name={s.name}
                                                    count={countFor(topics.map(t => t.id))}
                                                    onRename={name => handleSaveQSubject({ id: s.id, course_id: s.course_id, name })}
                                                    onDelete={() => handleDeleteQSubject(s)}
                                                    handle={drag.handle('subject', s.id, `Move ${s.name}`)}
                                                />
                                                <div style={{ paddingLeft: 'var(--space-4)', borderLeft: '2px solid var(--border-primary)', marginLeft: 'var(--space-1)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                                                    {topics.length === 0 && <span className="text-xs text-secondary">No topics yet.</span>}
                                                    {topics.map(t => (
                                                        <div key={`${t.id}:${t.name}`} {...drag.target([`qtopic:${s.id}`], t.id, (d, spot) => handleReorderQTopics(s.id, d.id, spot))} style={{ background: 'var(--bg-card)' }}>
                                                            <TaxonomyRow
                                                                name={t.name}
                                                                count={countFor([t.id])}
                                                                onRename={name => handleSaveQTopic({ id: t.id, subject_id: t.subject_id, name })}
                                                                onDelete={() => handleDeleteQTopic(t)}
                                                                handle={drag.handle(`qtopic:${s.id}`, t.id, `Move ${t.name}`)}
                                                            />
                                                        </div>
                                                    ))}
                                                    <AddNameRow
                                                        placeholder={`New topic in ${s.name}`}
                                                        label="Add topic"
                                                        onAdd={name => handleSaveQTopic({ subject_id: s.id, name })}
                                                    />
                                                </div>
                                            </div>
                                        );
                                    })}
                                    {subjects.length === 0 && <p className="text-sm text-secondary">{course.name} has no subjects yet.</p>}
                                    <AddNameRow
                                        placeholder={`New subject in ${course.name}, e.g. Physics`}
                                        label="Add subject"
                                        onAdd={name => handleSaveQSubject({ course_id: course.id, name })}
                                    />
                                </div>
                            )}
                        </div>
                    </div>
                );
            })()}

            {/* ===== IMPORT QUESTIONS MODAL ===== */}
            {importOpen && (
                <div className="modal-overlay" onClick={() => !importing && setImportOpen(false)}>
                    <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)' }}>
                            <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>Import Questions from JSON</h2>
                            <button className="btn btn-ghost btn-sm" onClick={() => setImportOpen(false)} disabled={importing}><X size={16} /></button>
                        </div>

                        <div className="input-group" style={{ marginBottom: 'var(--space-3)' }}>
                            <label>Course *</label>
                            <select className="select" value={importCourseName} onChange={e => { setImportCourseName(e.target.value); setImportLessonId(null); setImportTopicId(null); }}>
                                <option value="">Select a course…</option>
                                {courses.map(c => (
                                    <option key={c.id} value={c.name}>{c.name}</option>
                                ))}
                            </select>
                        </div>

                        <div className="input-group" style={{ marginBottom: 'var(--space-3)' }}>
                            <label htmlFor="import-quiz">Module › Quiz</label>
                            <QuizSelect id="import-quiz" places={places} courseName={importCourseName} value={importLessonId} onChange={setImportLessonId} />
                        </div>

                        <div className="input-group" style={{ marginBottom: 'var(--space-3)' }}>
                            <label htmlFor="import-topic">Subject › Topic</label>
                            <TopicSelect
                                id="import-topic"
                                courseId={courses.find(c => c.name === importCourseName)?.id}
                                subjects={qSubjects}
                                topics={qTopics}
                                value={importTopicId}
                                onChange={setImportTopicId}
                            />
                            <span className="text-xs text-secondary" style={{ marginTop: 4 }}>
                                For questions that don’t name a <code>subject</code> and <code>topic</code> in the file.
                            </span>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)', marginBottom: 'var(--space-3)' }}>
                            <div className="input-group">
                                <label htmlFor="import-difficulty">Difficulty</label>
                                <select id="import-difficulty" className="select" value={importDifficulty} onChange={e => setImportDifficulty(e.target.value as typeof importDifficulty)}>
                                    {DIFFICULTIES.map(d => <option key={d} value={d}>{DIFFICULTY_LABELS[d]}</option>)}
                                </select>
                                <span className="text-xs text-secondary" style={{ marginTop: 4 }}>
                                    For questions without a <code>difficulty</code> in the file.
                                </span>
                            </div>
                            <div className="input-group">
                                <label htmlFor="import-source">Source</label>
                                <select id="import-source" className="select" value={importSource} onChange={e => setImportSource(e.target.value as QuestionRow['source'])}>
                                    <option value="official-imat">Official IMAT</option>
                                    <option value="locomotive-original">LOCOMOTIVE</option>
                                    <option value="italian-medical">Italian Medical</option>
                                </select>
                            </div>
                        </div>

                        <p className="text-xs text-secondary" style={{ marginBottom: 'var(--space-3)' }}>
                            Every question in the file goes into the selected course{importLessonId ? ' and quiz' : ' bank'} with this source, and gets the difficulty given in the file or, if none, the one chosen above (each can be changed later per question). Questions get the subject and topic named in the file; any the course doesn’t have yet are added. {importTopicId ? 'Questions that don’t name one get the topic chosen above.' : 'Questions that don’t name one can be moved into topics later from the question list.'} LOCOMOTIVE questions are only available to paid students in Create Test.
                        </p>

                        <input
                            type="file"
                            accept=".json,application/json"
                            onChange={handleImportFile}
                            style={{ display: 'block', marginBottom: 'var(--space-3)', fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}
                        />

                        {(importItems.length > 0 || importErrors.length > 0) && (
                            <div style={{ background: 'var(--bg-glass)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)', padding: 'var(--space-3)', marginBottom: 'var(--space-4)', maxHeight: 220, overflowY: 'auto' }}>
                                <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, marginBottom: importErrors.length ? 'var(--space-2)' : 0 }}>
                                    {importFileName && <span className="text-xs" style={{ color: 'var(--text-tertiary)', fontWeight: 400 }}>{importFileName} — </span>}
                                    <span style={{ color: 'var(--color-success)' }}>{importItems.length} ready</span>
                                    {importErrors.length > 0 && <span style={{ color: 'var(--color-warning)', marginLeft: 8 }}>· {importErrors.length} skipped</span>}
                                </div>
                                {/* The Subject › Topic each question will get, and which are new to the course. */}
                                {importItems.length > 0 && (() => {
                                    const courseId = courses.find(c => c.name === importCourseName)?.id;
                                    const groups = new Map<string, { label: string; count: number; isNew: boolean }>();
                                    for (const it of importItems) {
                                        let key = 'form', label: string, isNew = false;
                                        if (it.tag) {
                                            key = subjectTopicKey(it.tag.subject, it.tag.topic);
                                            const s = qSubjects.find(x => x.course_id === courseId && taxonomyKey(x.name) === taxonomyKey(it.tag!.subject));
                                            const t = s && qTopics.find(x => x.subject_id === s.id && taxonomyKey(x.name) === taxonomyKey(it.tag!.topic));
                                            // An existing one shows as the course spells it.
                                            label = s && t ? `${s.name} › ${t.name}` : `${it.tag.subject} › ${it.tag.topic}`;
                                            isNew = !!courseId && !t;
                                        } else {
                                            label = importTopicId ? `${topicPath(importTopicId)} (chosen above)` : 'No topic yet';
                                        }
                                        const g = groups.get(key) ?? { label, count: 0, isNew };
                                        g.count++;
                                        groups.set(key, g);
                                    }
                                    // How many questions get each difficulty (the file's, else the form's).
                                    const levels = DIFFICULTIES.map(d => ({
                                        d,
                                        fromFile: importItems.filter(it => it.difficulty === d).length,
                                        fromForm: d === importDifficulty ? importItems.filter(it => !it.difficulty).length : 0,
                                    })).filter(l => l.fromFile + l.fromForm > 0);
                                    return (
                                        <>
                                            <ul style={{ margin: 'var(--space-2) 0 0', paddingLeft: 18, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                                                {[...groups.values()].map(g => (
                                                    <li key={g.label}>
                                                        {g.label}: {plural(g.count)}
                                                        {g.isNew && <span className="badge badge-accent" style={{ fontSize: 9, marginLeft: 6 }}>new, will be added</span>}
                                                    </li>
                                                ))}
                                            </ul>
                                            <p style={{ margin: 'var(--space-2) 0 0', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                                                Difficulty: {levels.map(l => `${l.fromFile + l.fromForm} ${DIFFICULTY_LABELS[l.d]}${l.fromForm ? ` (${l.fromFile ? `${l.fromForm} ` : ''}chosen above)` : ''}`).join(' · ')}
                                            </p>
                                            <p style={{ margin: 'var(--space-2) 0 0', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                                                Flashcards: {importItems.filter(it => it.card).length} of {plural(importItems.length)} {importItems.length === 1 ? 'has' : 'have'} one
                                                (<code>flashcard_front</code> and <code>flashcard_back</code>).
                                                {' '}Notive notes: {importItems.filter(it => it.note).length} (<code>notive_note</code>).
                                            </p>
                                        </>
                                    );
                                })()}
                                {importErrors.length > 0 && (
                                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--fs-xs)', color: 'var(--color-warning)' }}>
                                        {importErrors.slice(0, 20).map((er, i) => <li key={i}>{er}</li>)}
                                        {importErrors.length > 20 && <li>…and {importErrors.length - 20} more</li>}
                                    </ul>
                                )}
                            </div>
                        )}

                        <button
                            className="btn btn-primary"
                            style={{ width: '100%' }}
                            disabled={importing || importItems.length === 0 || !importCourseName.trim()}
                            onClick={handleRunImport}
                        >
                            {importing
                                ? <><Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> Importing…</>
                                : <><Upload size={16} /> Import {importItems.length || ''} question{importItems.length !== 1 ? 's' : ''}</>}
                        </button>
                    </div>
                </div>
            )}

            {/* ===== MODULE EDIT MODAL ===== */}
            {editingModule && (
                <div className="modal-overlay" onClick={() => setEditingModule(null)}>
                    <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 400 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-5)' }}>
                            <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>{editingModule.id ? 'Edit Module' : 'New Module'}</h2>
                            <button className="btn btn-ghost btn-sm" onClick={() => setEditingModule(null)}><X size={16} /></button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div className="input-group">
                                <label>Name</label>
                                <input className="input" value={editingModule.name || ''} onChange={e => setEditingModule({ ...editingModule, name: e.target.value })} placeholder="e.g. The Cell" />
                            </div>
                            {/* New modules get an ID made from the name, never one that's already used. */}
                            {editingModule.id && (
                                <div className="input-group">
                                    <label>ID (slug)</label>
                                    <input className="input" value={editingModule.id} disabled title="Set automatically when the module was created" />
                                </div>
                            )}
                            <div className="input-group">
                                <label>Sort Order</label>
                                <input className="input" type="number" value={editingModule.sort_order || 0} onChange={e => setEditingModule({ ...editingModule, sort_order: parseInt(e.target.value) || 0 })} />
                            </div>
                        </div>
                        <button className="btn btn-primary" style={{ width: '100%', marginTop: 'var(--space-5)' }} onClick={handleSaveModule} disabled={savingModule || !editingModule.name}>
                            {savingModule ? <><Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> Saving...</> : <><Save size={16} /> Save Module</>}
                        </button>
                    </div>
                </div>
            )}

            {/* ===== TOPIC EDIT MODAL ===== */}
            {editingTopic && (
                <div className="modal-overlay" onClick={() => setEditingTopic(null)}>
                    <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 450 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-5)' }}>
                            <h2 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>{editingTopic.id ? 'Edit Topic' : 'New Topic'}</h2>
                            <button className="btn btn-ghost btn-sm" onClick={() => setEditingTopic(null)}><X size={16} /></button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div className="input-group">
                                <label>Name</label>
                                <input className="input" value={editingTopic.name || ''} onChange={e => setEditingTopic({ ...editingTopic, name: e.target.value })} placeholder="e.g. Mitochondria" />
                            </div>
                            {(() => {
                                const topicCourse = courses.find(c => c.modules.some(m => m.id === editingTopic.module_id));
                                const subjects = qSubjects.filter(s => s.course_id === topicCourse?.id);
                                return (
                                    <div className="input-group">
                                        <label htmlFor="topic-subject">Subject</label>
                                        <select id="topic-subject" className="select" value={editingTopic.subject_id ?? ''} onChange={e => setEditingTopic({ ...editingTopic, subject_id: e.target.value || null })}>
                                            <option value="">No subject</option>
                                            {subjects.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                                        </select>
                                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                                            Students see the topic under this subject in its study block.{' '}
                                            {subjects.length === 0
                                                ? `${topicCourse?.name ?? 'This course'} has no subjects yet: add them with Subjects on the Structure page.`
                                                : 'Add or rename subjects with Subjects on the Structure page.'}
                                        </span>
                                    </div>
                                );
                            })()}
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)' }}>
                                {/* New topics get an ID made from the name, never one that's already used. */}
                                {editingTopic.id ? (
                                    <div className="input-group">
                                        <label>ID (slug)</label>
                                        <input className="input" value={editingTopic.id} disabled title="Set automatically when the topic was created" />
                                    </div>
                                ) : (
                                    <div className="input-group">
                                        <label>ID (slug)</label>
                                        <input className="input" value="Set automatically" disabled title="Made from the name; never one already used in any course" />
                                    </div>
                                )}
                                <div className="input-group">
                                    <label>Sort Order</label>
                                    <input className="input" type="number" value={editingTopic.sort_order || 0} onChange={e => setEditingTopic({ ...editingTopic, sort_order: parseInt(e.target.value) || 0 })} />
                                </div>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-4)' }}>
                                <div className="input-group">
                                    <label>Lesson Type</label>
                                    <select className="select" value={editingTopic.lesson_type || 'video'} onChange={e => setEditingTopic({ ...editingTopic, lesson_type: e.target.value as 'video' | 'pdf' | 'quiz' })}>
                                        <option value="video">Video</option>
                                        <option value="pdf">PDF</option>
                                        <option value="quiz">Quiz</option>
                                    </select>
                                </div>
                                <div className="input-group">
                                    <label>Question Count</label>
                                    {/* Kept up to date by the database from the questions placed in this quiz. */}
                                    <input className="input" type="number" value={editingTopic.question_count || 0} disabled title="Calculated automatically from the questions in this quiz" />
                                </div>
                            </div>
                            {editingTopic.lesson_type === 'pdf' && (
                                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', cursor: 'pointer', padding: 'var(--space-3)', border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-md)', background: editingTopic.allow_download ? 'rgba(109, 92, 232,0.1)' : 'transparent' }}>
                                    <input type="checkbox" style={{ marginTop: 3 }} checked={!!editingTopic.allow_download} onChange={e => setEditingTopic({ ...editingTopic, allow_download: e.target.checked })} />
                                    <span>
                                        <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, display: 'block' }}>Students can download this PDF</span>
                                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                                            Off: students can read it on the site but get no Download button. Slide decks (.pptx) are always downloadable, since that’s the only way to open them.
                                        </span>
                                    </span>
                                </label>
                            )}
                            <div className="input-group">
                                <label>Description (optional)</label>
                                <RichTextToolbar
                                    textareaRef={topicDescriptionRef}
                                    value={editingTopic.description || ''}
                                    onChange={val => setEditingTopic({ ...editingTopic, description: val })}
                                />
                                <textarea
                                    ref={topicDescriptionRef}
                                    className="input"
                                    rows={4}
                                    value={editingTopic.description || ''}
                                    onChange={e => setEditingTopic({ ...editingTopic, description: e.target.value })}
                                    placeholder="What this lesson covers, what to focus on…"
                                    style={{ resize: 'vertical', fontFamily: 'inherit', borderRadius: '0 0 var(--radius-md) var(--radius-md)' }}
                                />
                                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                                    Shown to students below the {editingTopic.lesson_type === 'pdf' ? 'PDF' : editingTopic.lesson_type === 'quiz' ? 'quiz' : 'video'}. Leave empty for none.
                                </span>
                            </div>
                        </div>
                        <button className="btn btn-primary" style={{ width: '100%', marginTop: 'var(--space-5)' }} onClick={handleSaveTopic} disabled={savingTopic || !editingTopic.name}>
                            {savingTopic ? <><Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> Saving...</> : <><Save size={16} /> Save Topic</>}
                        </button>
                    </div>
                </div>
            )}
        </AppLayout>
    );
}
