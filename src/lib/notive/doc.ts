// Notive page content: the rules the editor and the database share.
//
// Pages are stored as the editor's JSON (Tiptap/ProseMirror), not HTML. The
// database checks every save against the same lists and counts characters
// the same way (supabase/notive.sql: notive_doc_problem, notive_doc_text,
// notive_limit). Change both together.
//
// No imports: this file also runs in the database tests under plain Node.

export interface DocMark {
    type: string;
    attrs?: Record<string, unknown>;
}

export interface DocNode {
    type: string;
    attrs?: Record<string, unknown>;
    content?: DocNode[];
    marks?: DocMark[];
    text?: string;
}

export const EMPTY_DOC: DocNode = { type: 'doc', content: [{ type: 'paragraph' }] };

/** Same numbers as notive_limit() in the database. */
export const LIMITS = {
    freePages: 30,
    freeChars: 300,
    paidChars: 200000,
    folders: 500,
    depth: 4,
    title: 200,
    folderName: 100,
    latex: 5000,
    freeBytes: 100000,
    paidBytes: 4000000,
} as const;

export const NODE_TYPES = new Set([
    'doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem',
    'blockquote', 'horizontalRule', 'hardBreak', 'table', 'tableRow', 'tableHeader', 'tableCell',
    'details', 'detailsSummary', 'detailsContent', 'callout', 'inlineMath', 'blockMath',
]);

export const MARK_TYPES = new Set([
    'bold', 'italic', 'underline', 'strike', 'code', 'link', 'subscript', 'superscript', 'highlight', 'textStyle',
]);

// The colours are stored as CSS variables, so each theme (and the print
// view) can give them its own readable shade.
export const TEXT_COLORS = ['red', 'orange', 'green', 'blue', 'purple', 'gray'] as const;
export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'orange', 'purple'] as const;
export type TextColor = typeof TEXT_COLORS[number];
export type HighlightColor = typeof HIGHLIGHT_COLORS[number];
export const textColorValue = (c: TextColor) => `var(--nv-text-${c})`;
export const highlightValue = (c: HighlightColor) => `var(--nv-hl-${c})`;

export const FONT_VALUES = { sans: null, serif: 'var(--nv-font-serif)', mono: 'var(--nv-font-mono)' } as const;
export const SIZE_VALUES = { small: 'var(--nv-size-small)', normal: null, large: 'var(--nv-size-large)' } as const;
export type FontChoice = keyof typeof FONT_VALUES;
export type SizeChoice = keyof typeof SIZE_VALUES;

export const CALLOUT_VARIANTS = ['info', 'tip', 'warning', 'important'] as const;
export type CalloutVariant = typeof CALLOUT_VARIANTS[number];

const TEXT_COLOR_SET = new Set<unknown>(TEXT_COLORS.map(textColorValue));
const HIGHLIGHT_SET = new Set<unknown>(HIGHLIGHT_COLORS.map(highlightValue));
const FONT_SET = new Set<unknown>(Object.values(FONT_VALUES).filter(Boolean));
const SIZE_SET = new Set<unknown>(Object.values(SIZE_VALUES).filter(Boolean));
const CALLOUT_SET = new Set<unknown>(CALLOUT_VARIANTS);
const ALIGN_SET = new Set<unknown>(['left', 'center', 'right']);
const DIR_SET = new Set<unknown>(['ltr', 'rtl', 'auto']);
const LIST_TYPE_SET = new Set<unknown>(['1', 'a', 'A', 'i', 'I']);

/** Web links, email links, and links to another page of the notebook. */
export const WEB_LINK = /^(https?:\/\/|mailto:)/i;
export const PAGE_LINK = /^\/notive\?page=[0-9a-f-]{36}$/;
export const pageLink = (pageId: string) => `/notive?page=${pageId}`;
export function linkedPageId(href: string): string | null {
    return PAGE_LINK.test(href) ? href.slice('/notive?page='.length) : null;
}

// Blocks that start a new line (each after the first counts 1).
const LINE_BLOCKS = new Set(['paragraph', 'heading', 'detailsSummary', 'blockMath', 'horizontalRule']);

/** Length in Unicode code points, like Postgres char_length(). */
export function charLength(s: string): number {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        // A surrogate pair is one character.
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            const d = s.charCodeAt(i + 1);
            if (d >= 0xdc00 && d <= 0xdfff) i++;
        }
        n++;
    }
    return n;
}

/** The first `max` code points of s. */
export function sliceChars(s: string, max: number): string {
    if (max <= 0) return '';
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        if (n === max) return s.slice(0, i);
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            const d = s.charCodeAt(i + 1);
            if (d >= 0xdc00 && d <= 0xdfff) i++;
        }
        n++;
    }
    return s;
}

/** How the database stores a title or folder name: no control characters, no spaces at the ends. */
export function cleanTitle(s: string): string {
    return s.replace(/[\x01-\x1f\x7f]+/g, ' ').replace(/^ +| +$/g, '');
}

/**
 * The page body as plain text: what's searched and counted. Equations are
 * their LaTeX; every block after the first starts on a new line.
 */
export function docText(doc: DocNode): string {
    const parts: string[] = [];
    let first = true;
    const walk = (n: DocNode) => {
        if (n.type === 'text') parts.push(typeof n.text === 'string' ? n.text : '');
        else if (n.type === 'inlineMath') parts.push(String(n.attrs?.latex ?? ''));
        else if (n.type === 'hardBreak') parts.push('\n');
        else if (LINE_BLOCKS.has(n.type)) {
            if (!first) parts.push('\n');
            first = false;
            if (n.type === 'blockMath') parts.push(String(n.attrs?.latex ?? ''));
        }
        if (Array.isArray(n.content)) n.content.forEach(walk);
    };
    walk(doc);
    return parts.join('');
}

/** Characters a page uses: title plus body, as the database counts them. */
export function pageChars(title: string, doc: DocNode): number {
    return charLength(cleanTitle(title)) + charLength(docText(doc));
}

export function wordCount(text: string): number {
    const words = text.trim().match(/\S+/g);
    return words ? words.length : 0;
}

// ===== Cleaning =====

function cleanAttrs(type: string, attrs: Record<string, unknown> | undefined, isMark: boolean): Record<string, unknown> | undefined {
    if (!attrs || typeof attrs !== 'object') return undefined;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== null && typeof v === 'object' && !(k === 'colwidth' && Array.isArray(v))) continue;
        out[k] = v;
    }
    const keep = (k: string, ok: boolean, fallback: unknown = null) => {
        if (k in out && out[k] !== null && !ok) out[k] = fallback;
    };
    if (!isMark) {
        keep('textAlign', ALIGN_SET.has(out.textAlign));
        keep('dir', DIR_SET.has(out.dir));
        keep('indent', typeof out.indent === 'number' && out.indent >= 0 && out.indent <= 8 && Number.isInteger(out.indent), 0);
        if (type === 'heading' && ![1, 2, 3].includes(out.level as number)) out.level = 2;
        if (type === 'callout' && !CALLOUT_SET.has(out.variant)) out.variant = 'info';
        if (type === 'orderedList') {
            keep('type', LIST_TYPE_SET.has(out.type));
            keep('start', typeof out.start === 'number' && out.start >= 0 && out.start <= 100000, 1);
        }
        if (type === 'taskItem' || type === 'details') {
            if ('checked' in out && typeof out.checked !== 'boolean') out.checked = false;
        }
        if (type === 'tableCell' || type === 'tableHeader') {
            keep('colspan', typeof out.colspan === 'number' && out.colspan >= 1 && out.colspan <= 50, 1);
            keep('rowspan', typeof out.rowspan === 'number' && out.rowspan >= 1 && out.rowspan <= 500, 1);
            if (Array.isArray(out.colwidth)) {
                out.colwidth = out.colwidth.map(w => (typeof w === 'number' ? w : null));
            } else if ('colwidth' in out) out.colwidth = null;
        }
        if (type === 'inlineMath' || type === 'blockMath') {
            out.latex = sliceChars(typeof out.latex === 'string' ? out.latex : '', LIMITS.latex);
        }
    } else {
        if (type === 'textStyle') {
            keep('color', TEXT_COLOR_SET.has(out.color));
            keep('fontFamily', FONT_SET.has(out.fontFamily));
            keep('fontSize', SIZE_SET.has(out.fontSize));
        }
        if (type === 'highlight') keep('color', HIGHLIGHT_SET.has(out.color));
        if (type === 'link') out.class = null;
    }
    return out;
}

function cleanMarks(marks: DocMark[] | undefined): DocMark[] | undefined {
    if (!Array.isArray(marks)) return undefined;
    const out: DocMark[] = [];
    for (const m of marks) {
        if (!m || typeof m !== 'object' || !MARK_TYPES.has(m.type)) continue;
        if (m.type === 'link') {
            const href = typeof m.attrs?.href === 'string' ? m.attrs.href : '';
            if (!WEB_LINK.test(href) && !PAGE_LINK.test(href)) continue;
        }
        const attrs = cleanAttrs(m.type, m.attrs, true);
        out.push(attrs ? { type: m.type, attrs } : { type: m.type });
    }
    return out.length ? out : undefined;
}

function cleanNode(n: DocNode): DocNode | null {
    if (!n || typeof n !== 'object' || !NODE_TYPES.has(n.type)) return null;
    if (n.type === 'text') {
        if (typeof n.text !== 'string' || n.text === '') return null;
        const marks = cleanMarks(n.marks);
        return marks ? { type: 'text', text: n.text, marks } : { type: 'text', text: n.text };
    }
    const out: DocNode = { type: n.type };
    const attrs = cleanAttrs(n.type, n.attrs, false);
    if (attrs) out.attrs = attrs;
    if (Array.isArray(n.content)) {
        const content = n.content.map(cleanNode).filter((c): c is DocNode => c !== null);
        if (content.length) out.content = content;
    }
    const marks = cleanMarks(n.marks);
    if (marks) out.marks = marks;
    return out;
}

/**
 * Keeps only what the editor allows: known blocks and styles, the fixed
 * colour and font choices, web and notebook links. Run before every save,
 * so the database (which refuses anything else) never sees a problem.
 */
export function cleanDoc(doc: unknown): DocNode {
    const d = doc as DocNode;
    if (!d || typeof d !== 'object' || d.type !== 'doc') return EMPTY_DOC;
    const cleaned = cleanNode(d);
    if (!cleaned?.content?.length) return EMPTY_DOC;
    return cleaned;
}

/**
 * Bytes the database measures for this content (octet_length of jsonb as
 * text, which puts a space after every ':' and ',').
 */
export function docBytes(doc: DocNode): number {
    let separators = 0;
    const walk = (v: unknown) => {
        if (Array.isArray(v)) {
            separators += Math.max(0, v.length - 1);
            v.forEach(walk);
        } else if (v && typeof v === 'object') {
            const values = Object.values(v as Record<string, unknown>).filter(x => x !== undefined);
            separators += values.length + Math.max(0, values.length - 1);
            values.forEach(walk);
        }
    };
    walk(doc);
    return new TextEncoder().encode(JSON.stringify(doc)).length + separators;
}
