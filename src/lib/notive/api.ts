import type { SupabaseClient } from '@supabase/supabase-js';
import { DocNode } from './doc';

// Notive's data. Reads go straight to the tables (each student sees only
// their own rows); every write goes through a database function that
// checks the free and paid limits (supabase/notive.sql).

// ===== TYPES =====
export type NotiveAccess = 'paid' | 'free' | 'lapsed';
export type PageSort = 'manual' | 'edited' | 'name';

export interface NotivePrefs {
    sort?: PageSort;
    collapsed?: string[];
}

export interface NotiveStatus {
    access: NotiveAccess;
    pageCount: number;
    folderCount: number;
    limits: { pages: number; chars: number; folders: number; depth: number; title: number; latex: number; bytes: number };
    hasAccount: boolean;
    welcomed: boolean;
    recent: string[];
    prefs: NotivePrefs;
}

export type Subject = 'biology' | 'chemistry' | 'physics' | 'math' | 'logic' | 'general_knowledge';
export const SUBJECTS: { value: Subject; label: string }[] = [
    { value: 'biology', label: 'Biology' },
    { value: 'chemistry', label: 'Chemistry' },
    { value: 'physics', label: 'Physics' },
    { value: 'math', label: 'Math' },
    { value: 'logic', label: 'Logic' },
    { value: 'general_knowledge', label: 'General Knowledge' },
];

export interface FolderRow {
    id: string;
    parent_id: string | null;
    name: string;
    subject: Subject | null;
    position: number;
    created_at: string;
    updated_at: string;
}

export interface PageMeta {
    id: string;
    folder_id: string | null;
    title: string;
    pinned: boolean;
    position: number;
    revision: number;
    char_count: number;
    origin_kind: 'notebook' | 'lesson' | 'question';
    created_at: string;
    updated_at: string;
}

export interface PageFull extends PageMeta {
    content: DocNode;
}

export interface SaveResult {
    revision: number;
    updated_at: string;
    char_count: number;
    title: string;
    /** Another device had saved since this one loaded the page; its version is in the page history. */
    overwrote?: boolean;
}

export interface BinEntry {
    batch: string;
    deleted_at: string;
    kind: 'folder' | 'page';
    name: string | null;
    folders: number;
    pages: number;
}

export interface VersionMeta {
    id: string;
    page_id: string;
    title: string;
    char_count: number;
    saved_at: string;
    taken_at: string;
}

export interface SearchHit {
    page_id: string;
    title: string;
    folder_id: string | null;
    line: string;
    updated_at: string;
    pinned: boolean;
    origin_kind: string;
}

export interface SearchFilters {
    folderId?: string | null;
    subject?: Subject | null;
    pinned?: boolean;
    linked?: boolean;
}

// ===== ERRORS =====
export type NotiveErrorCode =
    | 'read_only' | 'page_limit' | 'too_long' | 'too_big' | 'title_too_long' | 'folder_limit' | 'depth' | 'cycle'
    | 'not_found' | 'no_folder' | 'bad_content' | 'bad_name' | 'offline' | 'signed_out' | 'not_allowed' | 'no_student' | 'other';

const MESSAGES: Record<NotiveErrorCode, string> = {
    read_only: 'Your notebook is read-only because your paid Notive has ended.',
    page_limit: 'You’ve used all the pages on your plan.',
    too_long: 'This page is over the character limit.',
    too_big: 'This page is too big to save. Split it into two pages.',
    title_too_long: 'That title is too long.',
    folder_limit: 'You’ve reached the most folders a notebook can have (500).',
    depth: 'Folders can only go 4 levels deep.',
    cycle: 'A folder can’t go inside itself.',
    not_found: 'That page or folder isn’t there any more. It may have been deleted on another device.',
    no_folder: 'That folder isn’t there any more.',
    bad_content: 'Part of this page couldn’t be saved. Try removing what you last pasted.',
    bad_name: 'Give it a name of 1 to 100 characters.',
    offline: 'You’re offline.',
    signed_out: 'You’ve been signed out. Sign in again to keep writing.',
    not_allowed: 'You don’t have access to this.',
    no_student: 'No account with that email.',
    other: 'Something went wrong. Please try again.',
};

const CODES: [string, NotiveErrorCode][] = [
    ['NOTIVE_READ_ONLY', 'read_only'], ['NOTIVE_PAGE_LIMIT', 'page_limit'], ['NOTIVE_TOO_LONG', 'too_long'],
    ['NOTIVE_TOO_BIG', 'too_big'], ['NOTIVE_TITLE_TOO_LONG', 'title_too_long'], ['NOTIVE_FOLDER_LIMIT', 'folder_limit'],
    ['NOTIVE_FOLDER_DEPTH', 'depth'], ['NOTIVE_FOLDER_CYCLE', 'cycle'], ['NOTIVE_NOT_FOUND', 'not_found'],
    ['NOTIVE_NO_FOLDER', 'no_folder'], ['NOTIVE_BAD_CONTENT', 'bad_content'], ['NOTIVE_BAD_NAME', 'bad_name'],
    ['NOTIVE_SIGNED_OUT', 'signed_out'], ['NOTIVE_NOT_ALLOWED', 'not_allowed'], ['NOTIVE_NO_STUDENT', 'no_student'],
];

export class NotiveError extends Error {
    code: NotiveErrorCode;
    constructor(code: NotiveErrorCode, message?: string) {
        super(message ?? MESSAGES[code]);
        this.code = code;
    }
}

function isNetworkFailure(message: string): boolean {
    return /failed to fetch|fetch failed|networkerror|network request failed|load failed|timeout/i.test(message);
}

function toError(error: { message: string; code?: string } | null): NotiveError | null {
    if (!error) return null;
    for (const [needle, code] of CODES) if (error.message.includes(needle)) return new NotiveError(code);
    if (isNetworkFailure(error.message) || (typeof navigator !== 'undefined' && !navigator.onLine)) return new NotiveError('offline');
    if (error.code === 'PGRST301' || /jwt/i.test(error.message)) return new NotiveError('signed_out');
    console.error('Notive error:', error.message);
    return new NotiveError('other');
}

/** Any thrown value as a NotiveError (fetch itself can throw when offline). */
export function asNotiveError(err: unknown): NotiveError {
    if (err instanceof NotiveError) return err;
    const message = err instanceof Error ? err.message : String(err);
    return toError({ message }) ?? new NotiveError('other');
}

async function call<T>(supabase: SupabaseClient, fn: string, args?: Record<string, unknown>): Promise<T> {
    let res;
    try {
        res = await supabase.rpc(fn, args);
    } catch (err) {
        throw asNotiveError(err);
    }
    if (res.error) throw toError(res.error);
    return res.data as T;
}

/** Every row of a query, page by page (Supabase returns at most 1,000 at a time). */
async function fetchAll<T>(
    page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<T[]> {
    const PAGE = 1000;
    const out: T[] = [];
    for (;;) {
        let res;
        try {
            res = await page(out.length, out.length + PAGE - 1);
        } catch (err) {
            throw asNotiveError(err);
        }
        if (res.error) throw toError(res.error);
        const rows = (res.data || []) as T[];
        out.push(...rows);
        if (rows.length < PAGE) return out;
    }
}

// ===== STATUS =====
interface StatusJson {
    access: NotiveAccess;
    page_count: number;
    folder_count: number;
    limits: NotiveStatus['limits'];
    has_account: boolean;
    welcomed: boolean;
    recent: string[];
    prefs: NotivePrefs;
}

function toStatus(s: StatusJson): NotiveStatus {
    return {
        access: s.access,
        pageCount: s.page_count,
        folderCount: s.folder_count,
        limits: s.limits,
        hasAccount: s.has_account,
        welcomed: s.welcomed,
        recent: s.recent || [],
        prefs: s.prefs || {},
    };
}

/** Opening the notebook. The first time, this makes the six subject folders. */
export async function openNotebook(supabase: SupabaseClient): Promise<NotiveStatus> {
    return toStatus(await call<StatusJson>(supabase, 'notive_open'));
}

/** The caller's status, changing nothing (the dashboard). */
export async function getNotiveStatus(supabase: SupabaseClient): Promise<NotiveStatus> {
    return toStatus(await call<StatusJson>(supabase, 'notive_status'));
}

export const setWelcomed = (supabase: SupabaseClient) => call<void>(supabase, 'notive_set_welcomed');
export const setPrefs = (supabase: SupabaseClient, prefs: NotivePrefs) => call<void>(supabase, 'notive_set_prefs', { p_prefs: prefs });
export const touchRecent = (supabase: SupabaseClient, pageId: string) => call<void>(supabase, 'notive_touch_recent', { p_page: pageId });
export const logLimit = (supabase: SupabaseClient, kind: 'char_limit' | 'page_limit') => call<void>(supabase, 'notive_log_limit', { p_kind: kind });

// ===== TREE =====
const FOLDER_COLS = 'id, parent_id, name, subject, position, created_at, updated_at';
const PAGE_COLS = 'id, folder_id, title, pinned, position, revision, char_count, origin_kind, created_at, updated_at';

export async function getTree(supabase: SupabaseClient, userId: string): Promise<{ folders: FolderRow[]; pages: PageMeta[] }> {
    const [folders, pages] = await Promise.all([
        fetchAll<FolderRow>((from, to) => supabase.from('notive_folders').select(FOLDER_COLS)
            .eq('user_id', userId).is('deleted_at', null).order('position').order('id').range(from, to)),
        fetchAll<PageMeta>((from, to) => supabase.from('notive_pages').select(PAGE_COLS)
            .eq('user_id', userId).is('deleted_at', null).order('position').order('id').range(from, to)),
    ]);
    return { folders, pages };
}

export async function getPage(supabase: SupabaseClient, pageId: string): Promise<PageFull | null> {
    let res;
    try {
        res = await supabase.from('notive_pages').select(`${PAGE_COLS}, content`).eq('id', pageId).is('deleted_at', null).maybeSingle();
    } catch (err) {
        throw asNotiveError(err);
    }
    if (res.error) throw toError(res.error);
    return res.data as PageFull | null;
}

/** Just the revision: has another device saved this page? */
export async function getPageRevision(supabase: SupabaseClient, pageId: string): Promise<{ revision: number; deleted: boolean } | null> {
    let res;
    try {
        res = await supabase.from('notive_pages').select('revision, deleted_at').eq('id', pageId).maybeSingle();
    } catch (err) {
        throw asNotiveError(err);
    }
    if (res.error) throw toError(res.error);
    return res.data ? { revision: res.data.revision, deleted: !!res.data.deleted_at } : null;
}

/** Full pages for the PDF export: one page, the pages under some folders, or all. */
export async function getPagesForExport(supabase: SupabaseClient, userId: string, opts: { pageId?: string; folderIds?: string[] }): Promise<PageFull[]> {
    return fetchAll<PageFull>((from, to) => {
        let q = supabase.from('notive_pages').select(`${PAGE_COLS}, content`).eq('user_id', userId).is('deleted_at', null);
        if (opts.pageId) q = q.eq('id', opts.pageId);
        if (opts.folderIds) q = q.in('folder_id', opts.folderIds);
        return q.order('position').order('id').range(from, to);
    });
}

/** The dashboard card: the latest edited pages, with their first line. */
export async function getRecentlyEdited(supabase: SupabaseClient, userId: string, limit = 4): Promise<(PageMeta & { search_text: string })[]> {
    let res;
    try {
        res = await supabase.from('notive_pages').select(`${PAGE_COLS}, search_text`)
            .eq('user_id', userId).is('deleted_at', null).order('updated_at', { ascending: false }).limit(limit);
    } catch (err) {
        throw asNotiveError(err);
    }
    if (res.error) throw toError(res.error);
    return (res.data || []) as (PageMeta & { search_text: string })[];
}

// ===== FOLDERS =====
export const createFolder = (supabase: SupabaseClient, parentId: string | null, name: string) =>
    call<FolderRow>(supabase, 'notive_create_folder', { p_parent: parentId, p_name: name });

export const renameFolder = (supabase: SupabaseClient, id: string, name: string) =>
    call<FolderRow>(supabase, 'notive_rename_folder', { p_id: id, p_name: name });

/** Puts `ids`, in this order, into `parentId` (null = top of the notebook). */
export const reorder = (supabase: SupabaseClient, kind: 'folder' | 'page', parentId: string | null, ids: string[]) =>
    call<void>(supabase, 'notive_reorder', { p_kind: kind, p_parent: parentId, p_ids: ids });

// ===== PAGES =====
export const createPage = (supabase: SupabaseClient, folderId: string | null, title = '') =>
    call<PageFull>(supabase, 'notive_create_page', { p_folder: folderId, p_title: title });

export const duplicatePage = (supabase: SupabaseClient, id: string) =>
    call<PageFull>(supabase, 'notive_duplicate_page', { p_id: id });

export const savePage = (supabase: SupabaseClient, id: string, title: string, content: DocNode, baseRevision: number) =>
    call<SaveResult>(supabase, 'notive_save_page', { p_id: id, p_title: title, p_content: content, p_base_revision: baseRevision });

export const renamePage = (supabase: SupabaseClient, id: string, title: string) =>
    call<SaveResult>(supabase, 'notive_rename_page', { p_id: id, p_title: title });

export const setPinned = (supabase: SupabaseClient, id: string, pinned: boolean) =>
    call<void>(supabase, 'notive_set_pinned', { p_id: id, p_pinned: pinned });

// ===== BIN =====
export const trash = (supabase: SupabaseClient, kind: 'folder' | 'page', id: string) =>
    call<{ batch: string; folders: number; pages: number }>(supabase, 'notive_trash', { p_kind: kind, p_id: id });

export const getBin = (supabase: SupabaseClient) => call<BinEntry[]>(supabase, 'notive_bin');

export const restoreBatch = (supabase: SupabaseClient, batch: string) =>
    call<{ folders: number; pages: number }>(supabase, 'notive_restore', { p_batch: batch });

/** Deletes for good: one batch, or everything in the bin. */
export const emptyBin = (supabase: SupabaseClient, batch?: string) =>
    call<{ folders: number; pages: number }>(supabase, 'notive_empty_bin', { p_batch: batch ?? null });

// ===== PAGE HISTORY =====
export async function getVersions(supabase: SupabaseClient, pageId: string): Promise<VersionMeta[]> {
    let res;
    try {
        res = await supabase.from('notive_page_versions').select('id, page_id, title, char_count, saved_at, taken_at')
            .eq('page_id', pageId).order('saved_at', { ascending: false });
    } catch (err) {
        throw asNotiveError(err);
    }
    if (res.error) throw toError(res.error);
    return (res.data || []) as VersionMeta[];
}

export async function getVersionContent(supabase: SupabaseClient, versionId: string): Promise<DocNode | null> {
    let res;
    try {
        res = await supabase.from('notive_page_versions').select('content').eq('id', versionId).maybeSingle();
    } catch (err) {
        throw asNotiveError(err);
    }
    if (res.error) throw toError(res.error);
    return (res.data?.content as DocNode) ?? null;
}

export const restoreVersion = (supabase: SupabaseClient, versionId: string) =>
    call<SaveResult>(supabase, 'notive_restore_version', { p_version: versionId });

// ===== SEARCH =====
export const search = (supabase: SupabaseClient, query: string, f: SearchFilters = {}) =>
    call<SearchHit[]>(supabase, 'notive_search', {
        p_query: query,
        p_folder: f.folderId ?? null,
        p_subject: f.subject ?? null,
        p_pinned: !!f.pinned,
        p_linked: !!f.linked,
    });

// ===== ADMIN (counts and dates only) =====
export interface NotiveUsage {
    notebooks: number;
    notebooks_with_pages: number;
    pages_live: number;
    pages_in_bin: number;
    folders_live: number;
    pages_by_origin: Record<string, number>;
    avg_pages_per_notebook: number | null;
    pages_created_7d: number;
    pages_created_30d: number;
    folders_created_30d: number;
    opened_7d: number;
    active_students_7d: number;
    paid_accounts: number;
    read_only_accounts: number;
    free_at_page_cap: number;
    char_limit_30d: number;
    page_limit_30d: number;
    limit_hit_60d: number;
    upgraded_within_14d: number;
    per_day: { day: string; pages: number; folders: number; opened: number }[];
}

export const adminGetNotiveUsage = (supabase: SupabaseClient) => call<NotiveUsage>(supabase, 'notive_admin_usage');

export interface AdminBinEntry {
    user_id: string;
    batch: string;
    deleted_at: string;
    purge_on: string;
    kind: 'folder' | 'page';
    folders: number;
    pages: number;
}

export const adminGetStudentBin = (supabase: SupabaseClient, email: string) =>
    call<AdminBinEntry[]>(supabase, 'notive_admin_bin', { p_email: email });

export const adminRestoreBatch = (supabase: SupabaseClient, userId: string, batch: string) =>
    call<{ folders: number; pages: number }>(supabase, 'notive_admin_restore', { p_user: userId, p_batch: batch });
