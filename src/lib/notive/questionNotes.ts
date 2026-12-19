import type { SupabaseClient } from '@supabase/supabase-js';
import type { NotiveAccess } from './api';
import { rpcAll, NOTE_MAX } from '../preparedCards';

export { NOTE_MAX };

// "Add to Notive" in a question's review: a short explanation written by
// the Locomotive team goes into the student's notebook, on the page for
// the question's topic. See supabase/notive-question-notes.sql.

export interface QuestionNoteStatus {
    access: NotiveAccess;
    /** Free adds used (free accounts get `limit` in total). */
    used: number;
    limit: number;
    /** The question has an explanation from the team. */
    prepared: boolean;
    /** The page it's on, if the student already added it (from this or another question). */
    pageId: string | null;
    pageTitle: string | null;
}

export interface AddedQuestionNote {
    /** False when it was already in the notebook. */
    added: boolean;
    pageId: string;
    pageTitle: string;
    folder: string | null;
    body: string;
    access: NotiveAccess;
    used: number;
    limit: number;
}

export type QuestionNoteErrorCode = 'locked' | 'read_only' | 'page_limit' | 'none' | 'not_allowed' | 'page_changed' | 'other';

export class QuestionNoteError extends Error {
    code: QuestionNoteErrorCode;
    constructor(code: QuestionNoteErrorCode, message: string) {
        super(message);
        this.code = code;
    }
}

const ERRORS: [string, QuestionNoteErrorCode, string][] = [
    ['NOTE_LOCKED', 'locked', 'You’ve used your free Notive notes.'],
    ['NOTIVE_READ_ONLY', 'read_only', 'Your notebook is read-only because your paid Notive has ended.'],
    ['NOTIVE_PAGE_LIMIT', 'page_limit', 'Your notebook is full: you’ve used all the pages on the free plan. Delete a page in Notive (and empty it from the bin) to make room.'],
    ['NOTE_NONE', 'none', 'This question doesn’t have a Notive explanation any more.'],
    ['NOTE_NOT_ALLOWED', 'not_allowed', 'You can add notes only from questions in your handed-in tests.'],
    ['NOTE_PAGE_CHANGED', 'page_changed', 'The page has changed since the note was added. Remove the note on the page in Notive instead.'],
];

function toError(message: string): QuestionNoteError {
    for (const [needle, code, text] of ERRORS) if (message.includes(needle)) return new QuestionNoteError(code, text);
    console.error('Notive note:', message);
    return new QuestionNoteError('other', 'Something went wrong. Please try again.');
}

async function call<T>(supabase: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw toError(error.message);
    return data as T;
}

interface StatusJson {
    access: NotiveAccess;
    used: number;
    limit: number;
    questions: { question_id: string; prepared: boolean; page_id: string | null; page_title: string | null }[];
}

/** Null when the student hasn't had the question in a handed-in test. */
export async function getQuestionNoteStatus(supabase: SupabaseClient, questionId: string): Promise<QuestionNoteStatus | null> {
    const s = await call<StatusJson | null>(supabase, 'question_notes_status', { p_question_ids: [questionId] });
    const q = s?.questions.find(x => x.question_id === questionId);
    if (!s || !q) return null;
    return { access: s.access, used: s.used, limit: s.limit, prepared: q.prepared, pageId: q.page_id, pageTitle: q.page_title };
}

export async function addQuestionNote(supabase: SupabaseClient, questionId: string): Promise<AddedQuestionNote> {
    const r = await call<{
        added: boolean; page_id: string; page_title: string; folder: string | null; body: string;
        access: NotiveAccess; used: number; limit: number;
    }>(supabase, 'add_question_note', { p_question_id: questionId });
    return {
        added: r.added, pageId: r.page_id, pageTitle: r.page_title, folder: r.folder, body: r.body,
        access: r.access, used: r.used, limit: r.limit,
    };
}

/** Takes it out again (a page made for it goes too). The free add isn't given back. */
export async function undoQuestionNote(supabase: SupabaseClient, questionId: string): Promise<void> {
    await call<void>(supabase, 'undo_question_note', { p_question_id: questionId });
}

// ===== Admin =====
export interface QuestionNoteRow {
    question_id: string;
    note_id: string;
    body: string;
}

export async function adminGetQuestionNotes(supabase: SupabaseClient): Promise<QuestionNoteRow[]> {
    return rpcAll<QuestionNoteRow>(supabase, 'admin_question_notes');
}

/** Empty body: the question has no explanation. Questions with the same text share one. */
export async function adminSetQuestionNote(supabase: SupabaseClient, questionId: string, body: string): Promise<void> {
    const { error } = await supabase.rpc('admin_set_question_note', { p_question_id: questionId, p_body: body });
    if (error) throw new Error(error.message);
}

export async function adminImportQuestionNotes(supabase: SupabaseClient, rows: { question_id: string; body: string }[]): Promise<{ notes: number; unknown: string[] }> {
    const { data, error } = await supabase.rpc('admin_import_question_notes', { p_rows: rows });
    if (error) throw new Error(error.message);
    return data as { notes: number; unknown: string[] };
}
