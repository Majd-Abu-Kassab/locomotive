import type { SupabaseClient } from '@supabase/supabase-js';

// Prepared flashcards: written by the Locomotive team, one per question (or
// shared by questions that test the same point). Students add them to
// Memotive from a question's review. Admin only; see
// supabase/question-flashcards.sql.

export const CARD_MAX = 300;
/** A Notive note's most characters (supabase/notive-question-notes.sql). */
export const NOTE_MAX = 300;


export interface QuestionCard {
    question_id: string;
    card_id: string;
    front: string;
    back: string;
}

export interface CardRow {
    question_id: string;
    front: string;
    back: string;
}

/**
 * Every row of an admin list function, page by page: Supabase returns at
 * most 1,000 rows a request, so one call would silently drop the rest.
 */
export async function rpcAll<T>(supabase: SupabaseClient, fn: string): Promise<T[]> {
    const PAGE = 1000;
    const out: T[] = [];
    for (;;) {
        const { data, error } = await supabase.rpc(fn).order('question_id').range(out.length, out.length + PAGE - 1);
        if (error) throw new Error(error.message);
        const rows = (data || []) as T[];
        out.push(...rows);
        if (rows.length < PAGE) return out;
    }
}

/** Every question that has a card, with its card. */
export async function adminGetQuestionCards(supabase: SupabaseClient): Promise<QuestionCard[]> {
    return rpcAll<QuestionCard>(supabase, 'admin_question_cards');
}

/**
 * Set one question's card. sameAs: use that question's card instead. Empty
 * front and back: no card. separate: a card shared with other questions is
 * copied for this one instead of changed for all.
 */
export async function adminSetQuestionCard(supabase: SupabaseClient, questionId: string, card: {
    front: string; back: string; sameAs?: string | null; separate?: boolean;
}): Promise<void> {
    const { error } = await supabase.rpc('admin_set_question_card', {
        p_question_id: questionId,
        p_front: card.front,
        p_back: card.back,
        p_same_as: card.sameAs || null,
        p_separate: !!card.separate,
    });
    if (error) throw new Error(error.message);
}

export async function adminImportQuestionCards(supabase: SupabaseClient, rows: CardRow[]): Promise<{ cards: number; unknown: string[] }> {
    const { data, error } = await supabase.rpc('admin_import_question_cards', { p_rows: rows });
    if (error) throw new Error(error.message);
    return data as { cards: number; unknown: string[] };
}

/**
 * The "Summary to learn" part of an explanation, as a starting point for a
 * card's back. Every explanation has one, under a bold heading
 * ("**Summary to learn**", sometimes with 📚 or a colon). Empty if missing.
 */
export function summaryToLearn(explanation: string): string {
    const m = /\*\*\s*(?:📚\s*)?Summary to learn\s*:?\s*\*\*\s*:?/i.exec(explanation || '');
    if (!m) return '';
    let rest = explanation.slice(m.index + m[0].length);
    // Up to the next bold heading on a line of its own, or the next paragraph that opens
    // with a label such as "*Note:*" (these talk about the answer key, not the point to learn).
    const next = rest.search(/\n\s*\n\s*(?:\*\*?|_)[^*_\n]{1,40}(?:\*\*?|_)|\n\s*\*\*[^*\n]+\*\*\s*:?\s*(?:\n|$)/);
    if (next >= 0) rest = rest.slice(0, next);
    return rest.trim();
}

// ===== CSV =====
const needsQuotes = /[",;\r\n]/;

/** Rows to CSV text, with a BOM so Excel reads accents and symbols correctly. */
export function toCsv(rows: string[][]): string {
    return '﻿' + rows.map(r => r.map(v => needsQuotes.test(v) ? `"${v.replace(/"/g, '""')}"` : v).join(',')).join('\r\n');
}

/** CSV text to rows. Handles quoted fields with commas, quotes and line breaks, and ';' files from Excel. */
export function parseCsv(text: string): string[][] {
    const src = text.replace(/^﻿/, '');
    const firstLine = src.slice(0, src.search(/\r?\n|$/));
    const sep = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (quoted) {
            if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
            else if (ch === '"') quoted = false;
            else field += ch;
        } else if (ch === '"' && field === '') {
            quoted = true;
        } else if (ch === sep) {
            row.push(field); field = '';
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && src[i + 1] === '\n') i++;
            row.push(field); field = '';
            rows.push(row); row = [];
        } else {
            field += ch;
        }
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(v => v.trim() !== ''));
}

export interface ParsedCardFile {
    /** Ready to import. */
    rows: CardRow[];
    /** Notive explanations (the optional notive_note column), ready to import. */
    notes: { question_id: string; body: string }[];
    /** Rows with no front yet (an unfilled line of the sheet): skipped. */
    notWritten: number;
    /** Rows that can't be imported, with why. */
    problems: string[];
}

/**
 * A CSV (question_id, front, back and optional notive_note columns; others
 * ignored) or JSON ([{question_id, front, back, notive_note?}]) file.
 */
export function parseCardFile(text: string, fileName: string): ParsedCardFile {
    let raw: { question_id: string; front: string; back: string; note: string; where: string }[] = [];
    const isJson = /\.json$/i.test(fileName) || /^\s*[[{]/.test(text.replace(/^﻿/, ''));
    if (isJson) {
        let data: unknown;
        try { data = JSON.parse(text.replace(/^﻿/, '')); } catch { return { rows: [], notes: [], notWritten: 0, problems: ['The file isn’t valid JSON.'] }; }
        const list = Array.isArray(data) ? data : (data as { cards?: unknown })?.cards;
        if (!Array.isArray(list)) return { rows: [], notes: [], notWritten: 0, problems: ['The JSON should be a list: [{"question_id": "…", "front": "…", "back": "…"}].'] };
        raw = list.map((x, i) => {
            const o = (x ?? {}) as Record<string, unknown>;
            return {
                question_id: String(o.question_id ?? o.id ?? ''), front: String(o.front ?? ''), back: String(o.back ?? ''),
                note: String(o.notive_note ?? ''), where: `Item ${i + 1}`,
            };
        });
    } else {
        const table = parseCsv(text);
        const head = (table[0] ?? []).map(h => h.trim().toLowerCase().replace(/\s+/g, '_'));
        const col = (...names: string[]) => head.findIndex(h => names.includes(h));
        const qi = col('question_id', 'id', 'question');
        const fi = col('front', 'flashcard_front');
        const bi = col('back', 'flashcard_back');
        const ni = col('notive_note', 'notive');
        if (qi < 0 || fi < 0 || bi < 0) {
            return { rows: [], notes: [], notWritten: 0, problems: ['The first row needs the column names question_id, front and back.'] };
        }
        raw = table.slice(1).map((r, i) => ({
            question_id: r[qi] ?? '', front: r[fi] ?? '', back: r[bi] ?? '', note: ni < 0 ? '' : r[ni] ?? '', where: `Row ${i + 2}`,
        }));
    }

    const rows: CardRow[] = [];
    const notes: { question_id: string; body: string }[] = [];
    const problems: string[] = [];
    let notWritten = 0;
    for (const r of raw) {
        const id = r.question_id.trim();
        const front = r.front.trim();
        const back = r.back.trim();
        const note = r.note.trim();
        if (note) {
            if (!id) problems.push(`${r.where}: no question_id.`);
            else if (note.length > NOTE_MAX) problems.push(`${r.where} (${id}): the Notive note is ${note.length} characters; the most is ${NOTE_MAX}.`);
            else notes.push({ question_id: id, body: note });
        }
        if (!front) { notWritten++; continue; }
        if (!id) problems.push(`${r.where}: no question_id.`);
        else if (!back) problems.push(`${r.where} (${id}): the back is empty.`);
        else if (front.length > CARD_MAX || back.length > CARD_MAX) {
            problems.push(`${r.where} (${id}): ${front.length > CARD_MAX ? 'front' : 'back'} is ${Math.max(front.length, back.length)} characters; the most is ${CARD_MAX}.`);
        } else rows.push({ question_id: id, front, back });
    }
    return { rows, notes, notWritten, problems };
}
