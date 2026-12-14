'use client';

import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { EditorContent, useEditor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { DOMParser as PMDOMParser, Slice, type Node as PMNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { ExternalLink, Pencil, Unlink, AlertTriangle, CloudOff, Check, Loader2, Lock, X } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import { DocNode, cleanDoc, cleanTitle, charLength, docBytes, linkedPageId, pageLink, sliceChars, wordCount, docText, LIMITS } from '@/lib/notive/doc';
import { NotiveStatus, PageFull, PageMeta, SaveResult, asNotiveError, getPage, getPageRevision, savePage, logLimit } from '@/lib/notive/api';
import { clearDraft, loadDraft, saveDraft } from '@/lib/notive/drafts';
import { timeAgo } from '@/lib/notive/format';
import { pageTitle } from '@/lib/notive/tree';
import EquationBuilder, { EqMode } from '@/components/equations/EquationBuilder';
import SymbolPicker from '@/components/equations/SymbolPicker';
import { notiveExtensions } from './editor/extensions';
import { pmChars } from './editor/CharLimit';
import { cleanPastedHtml, plainTextWithMath } from './editor/paste';
import { fractionKey, acceptFraction, type FractionOffer } from './editor/FractionHint';
import type { SlashAction, SlashMenuState } from './editor/SlashMenu';
import Toolbar, { ToolbarAction } from './Toolbar';
import { FindBar, LinkDialog, PageLinkPicker, SlashPopup } from './EditorParts';

export interface PageEditorHandle {
    /** Saves now (before duplicating, moving, printing…). */
    flush: () => Promise<void>;
    /** The page was renamed from the tree. */
    applyRename: (title: string, revision: number) => void;
    /** Another part of the page (history restore) replaced the content. */
    reload: () => Promise<void>;
}

type SaveState = 'saved' | 'unsaved' | 'saving' | 'offline' | 'error' | 'readonly';

interface Props {
    userId: string;
    page: PageFull;
    status: NotiveStatus;
    pages: PageMeta[];
    paths: Map<string, string>;
    folderPath: string;
    handleRef: React.MutableRefObject<PageEditorHandle | null>;
    onSaved: (id: string, patch: Partial<PageMeta>) => void;
    onOpenPage: (id: string) => void;
    onReadOnly: () => void;
    onGone: (reason: 'deleted' | 'missing') => void;
    headerActions?: ReactNode;
}

interface EqState {
    mode: EqMode;
    latex: string;
    range: { from: number; to: number };
    editPos?: number;
    byDollar?: boolean;
}

interface EditorCallbacks {
    editMath: (pos: number, node: PMNode) => void;
    slashAction: (a: SlashAction) => void;
    hitLimit: () => void;
    truncated: () => void;
    openEquation: (mode: EqMode, byDollar?: boolean, latex?: string) => void;
    openLink: () => void;
    openFind: () => void;
}

const SAVE_DELAY = 1000;
const DRAFT_DELAY = 300;
const POLL_MS = 30000;

export default function PageEditor({ userId, page, status, pages, paths, folderPath, handleRef, onSaved, onOpenPage, onReadOnly, onGone, headerActions }: Props) {
    const supabase = useSupabase();
    const readOnly = status.access === 'lapsed';
    const free = status.access === 'free';
    const limitChars = status.limits.chars;

    // What to start with: a draft left on this device beats the saved copy.
    const initial = useMemo(() => {
        const draft = loadDraft(userId, page.id);
        const saved = cleanDoc(page.content);
        if (draft && !readOnly) {
            const content = cleanDoc(draft.content);
            const differs = JSON.stringify(content) !== JSON.stringify(saved) || cleanTitle(draft.title) !== page.title;
            if (differs) return { title: draft.title, content, fromDraft: true, baseRevision: draft.baseRevision };
        }
        if (draft) clearDraft(userId, page.id);
        return { title: page.title, content: saved, fromDraft: false, baseRevision: page.revision };
        // Only when the page first opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const [title, setTitle] = useState(initial.title);
    const titleRef = useRef(initial.title);
    const [saveState, setSaveState] = useState<SaveState>(readOnly ? 'readonly' : initial.fromDraft ? 'unsaved' : 'saved');
    const [savedAt, setSavedAt] = useState(page.updated_at);
    const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'warn' } | null>(
        initial.fromDraft ? { text: 'Changes you made on this device that weren’t saved yet are back, and are being saved now.', tone: 'info' } : null,
    );
    const [bodyChars, setBodyChars] = useState(0);
    const [words, setWords] = useState(0);
    const [limitHit, setLimitHit] = useState(false);
    const [eq, setEq] = useState<EqState | null>(null);
    const [linkOpen, setLinkOpen] = useState(false);
    const [pageLinkOpen, setPageLinkOpen] = useState(false);
    const [symbolAt, setSymbolAt] = useState<{ top: number; left: number } | null>(null);
    const [findOpen, setFindOpen] = useState(false);
    const [slash, setSlash] = useState<SlashMenuState | null>(null);
    const [slashIndex, setSlashIndex] = useState(0);
    const [fraction, setFraction] = useState<{ offer: FractionOffer; top: number; left: number } | null>(null);
    const [, setTick] = useState(0);

    const revisionRef = useRef(initial.baseRevision);
    const dirtyRef = useRef(initial.fromDraft);
    const savingRef = useRef(false);
    const lastTypedRef = useRef(Date.now());
    const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const goneRef = useRef(false);
    const readOnlyRef = useRef(readOnly);
    const loggedLimit = useRef(false);
    const slashRef = useRef<SlashMenuState | null>(null);
    const slashIndexRef = useRef(0);
    const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const flashNotice = useCallback((text: string, tone: 'info' | 'warn' = 'info', ms = 7000) => {
        setNotice({ text, tone });
        if (noticeTimer.current) clearTimeout(noticeTimer.current);
        if (ms) noticeTimer.current = setTimeout(() => setNotice(null), ms);
    }, []);

    const titleChars = () => charLength(cleanTitle(titleRef.current));

    const hitLimit = useCallback(() => {
        setLimitHit(true);
        if (free && !loggedLimit.current) {
            loggedLimit.current = true;
            logLimit(supabase, 'char_limit').catch(() => {});
        }
        if (!free) flashNotice(`This page has reached its maximum length (${limitChars.toLocaleString()} characters). Start a new page to keep writing.`, 'warn');
    }, [free, supabase, flashNotice, limitChars]);

    // Callbacks the editor calls; refs so the editor is built only once.
    const hooks = useRef<EditorCallbacks>({
        editMath: () => {},
        slashAction: () => {},
        hitLimit: () => {},
        truncated: () => {},
        openEquation: () => {},
        openLink: () => {},
        openFind: () => {},
    });
    hooks.current.hitLimit = hitLimit;
    hooks.current.truncated = () => {
        setLimitHit(true);
        flashNotice(free
            ? `Only the first part was pasted: free pages hold ${limitChars} characters.`
            : 'Only the first part was pasted: the page reached its maximum length.', 'warn');
    };

    const extensions = useMemo(() => notiveExtensions({
        onEditMath: (pos, node) => hooks.current.editMath(pos, node),
        limit: {
            getBudget: () => limitChars - titleChars(),
            onBlocked: () => hooks.current.hitLimit(),
            onTruncated: () => hooks.current.truncated(),
        },
        slash: {
            onChange: s => {
                slashRef.current = s;
                setSlash(s);
                if (!s) {
                    slashIndexRef.current = 0;
                    setSlashIndex(0);
                } else if (slashIndexRef.current >= s.items.length) {
                    slashIndexRef.current = 0;
                    setSlashIndex(0);
                }
            },
            onKeyDown: e => {
                const s = slashRef.current;
                if (!s || !s.items.length) return false;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    const d = e.key === 'ArrowDown' ? 1 : -1;
                    slashIndexRef.current = (slashIndexRef.current + d + s.items.length) % s.items.length;
                    setSlashIndex(slashIndexRef.current);
                    return true;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                    s.pick(s.items[slashIndexRef.current]);
                    return true;
                }
                return false;
            },
            onAction: a => hooks.current.slashAction(a),
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), []);

    const editor = useEditor({
        immediatelyRender: false,
        editable: !readOnly,
        extensions,
        content: initial.content,
        editorProps: {
            attributes: { class: 'nv-prose', spellcheck: 'true', 'aria-label': 'Page text', role: 'textbox', 'aria-multiline': 'true' },
            transformPastedHTML: html => {
                const info = { droppedPictures: false };
                const out = cleanPastedHtml(html, info);
                if (info.droppedPictures) flashNotice('Pictures can’t go in notes yet, so they were left out.', 'info');
                return out;
            },
            clipboardTextParser: ((text: string, $context: import('@tiptap/pm/model').ResolvedPos, _plain: boolean, view: EditorView) => {
                const html = plainTextWithMath(text);
                if (!html) return null;
                const dom = document.createElement('div');
                dom.innerHTML = html;
                return PMDOMParser.fromSchema(view.state.schema).parseSlice(dom, { preserveWhitespace: true, context: $context });
            }) as unknown as (text: string, $context: import('@tiptap/pm/model').ResolvedPos, plain: boolean, view: EditorView) => Slice,
            handleTextInput: (view, from, to, text) => {
                if (text !== '$' || view.state.selection.$from.parent.type.spec.code) return false;
                if (view.state.selection.$from.marks().some(m => m.type.name === 'code')) return false;
                hooks.current.openEquation('inline', true);
                return true;
            },
            handleKeyDown: (_view, e) => {
                const mod = e.metaKey || e.ctrlKey;
                if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
                    e.preventDefault();
                    hooks.current.openLink();
                    return true;
                }
                if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
                    e.preventDefault();
                    hooks.current.openFind();
                    return true;
                }
                return false;
            },
            handleClick: (view, pos, e) => {
                // Links open with Ctrl/Cmd+click while editing, and with a plain click when read-only.
                const $pos = view.state.doc.resolve(pos);
                const link = $pos.marks().find(m => m.type.name === 'link');
                if (!link) return false;
                if (view.editable && !(e.metaKey || e.ctrlKey)) return false;
                openHref(String(link.attrs.href || ''));
                return true;
            },
        },
        onUpdate: () => onChangeRef.current(),
        onTransaction: ({ editor: ed, transaction }) => {
            const offer = fractionKey.getState(ed.state);
            if (offer) {
                try {
                    const c = ed.view.coordsAtPos(offer.to);
                    const top = c.bottom + 6;
                    const left = c.left;
                    // Same offer in the same place: keep the state, or every
                    // transaction would re-render and loop.
                    setFraction(prev => (prev && prev.offer.from === offer.from && prev.offer.to === offer.to
                        && prev.offer.num === offer.num && prev.offer.den === offer.den && prev.top === top && prev.left === left)
                        ? prev : { offer, top, left });
                } catch {
                    setFraction(prev => (prev ? null : prev));
                }
            } else if (transaction.docChanged || transaction.selectionSet || transaction.getMeta(fractionKey) !== undefined) {
                setFraction(prev => (prev ? null : prev));
            }
        },
    });

    const openHref = (href: string) => {
        const pid = linkedPageId(href);
        if (pid) onOpenPage(pid);
        else if (/^(https?:\/\/|mailto:)/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
    };

    // ===== Counting =====
    const recount = useCallback(() => {
        if (!editor) return;
        setBodyChars(pmChars(editor.state.doc));
    }, [editor]);

    const wordsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const recountWords = useCallback(() => {
        if (wordsTimer.current) clearTimeout(wordsTimer.current);
        wordsTimer.current = setTimeout(() => {
            if (editor) setWords(wordCount(docText(editor.getJSON() as DocNode)));
        }, 400);
    }, [editor]);

    useEffect(() => {
        if (!editor) return;
        recount();
        recountWords();
        // A draft came back: save it now.
        if (initial.fromDraft) scheduleSave(200);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editor]);

    // ===== Saving =====
    const writeDraft = useCallback(() => {
        if (!editor || readOnlyRef.current) return;
        saveDraft(userId, page.id, {
            title: titleRef.current,
            content: editor.getJSON() as DocNode,
            baseRevision: revisionRef.current,
            at: lastTypedRef.current,
        });
    }, [editor, userId, page.id]);

    const save = useCallback(async (): Promise<void> => {
        if (!editor || goneRef.current || readOnlyRef.current) return;
        if (savingRef.current) {
            // Saved again once the one in flight is done.
            return;
        }
        if (!dirtyRef.current) return;
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            setSaveState('offline');
            return;
        }
        if (saveTimer.current) clearTimeout(saveTimer.current);
        savingRef.current = true;
        dirtyRef.current = false;
        const startedAt = lastTypedRef.current;
        const content = cleanDoc(editor.getJSON());
        const sentTitle = titleRef.current;
        setSaveState('saving');
        if (docBytes(content) > status.limits.bytes) {
            savingRef.current = false;
            dirtyRef.current = true;
            setSaveState('error');
            flashNotice('This page is too big to save. Split it into two pages.', 'warn', 0);
            return;
        }
        let res: SaveResult;
        try {
            res = await savePage(supabase, page.id, sentTitle, content, revisionRef.current);
        } catch (err) {
            savingRef.current = false;
            dirtyRef.current = true;
            const e = asNotiveError(err);
            if (e.code === 'offline') {
                setSaveState('offline');
            } else if (e.code === 'read_only') {
                readOnlyRef.current = true;
                setSaveState('readonly');
                editor.setEditable(false);
                onReadOnly();
            } else if (e.code === 'not_found') {
                goneRef.current = true;
                onGone('deleted');
            } else {
                setSaveState('error');
                if (e.code === 'too_long') {
                    setLimitHit(true);
                    flashNotice('This page is over the character limit, so the last changes weren’t saved. Shorten it a little.', 'warn', 0);
                } else if (e.code === 'signed_out') {
                    flashNotice('You’ve been signed out. Your text is kept on this device; sign in again to save it.', 'warn', 0);
                } else {
                    flashNotice(e.message, 'warn');
                    if (retryTimer.current) clearTimeout(retryTimer.current);
                    retryTimer.current = setTimeout(() => { dirtyRef.current = true; void save(); }, 10000);
                }
            }
            return;
        }
        savingRef.current = false;
        revisionRef.current = res.revision;
        setSavedAt(res.updated_at);
        clearDraft(userId, page.id, startedAt);
        onSaved(page.id, { title: res.title, updated_at: res.updated_at, char_count: res.char_count, revision: res.revision });
        if (res.overwrote) {
            flashNotice('This page had also been changed on another device. Your version is the one kept; the other is in Page history.', 'info', 10000);
        }
        if (dirtyRef.current) scheduleSave(SAVE_DELAY);
        else setSaveState('saved');
    }, [editor, supabase, page.id, userId, status.limits.bytes, onSaved, onReadOnly, onGone, flashNotice]);

    const saveRef = useRef(save);
    saveRef.current = save;

    function scheduleSave(ms = SAVE_DELAY) {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => { void saveRef.current(); }, ms);
    }

    function onChange() {
        if (readOnlyRef.current || goneRef.current) return;
        dirtyRef.current = true;
        lastTypedRef.current = Date.now();
        setSaveState(s => (s === 'offline' && !navigator.onLine ? 'offline' : 'unsaved'));
        recount();
        recountWords();
        if (draftTimer.current) clearTimeout(draftTimer.current);
        draftTimer.current = setTimeout(writeDraft, DRAFT_DELAY);
        scheduleSave();
    }

    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    // Back online: save what's waiting.
    useEffect(() => {
        const online = () => { if (dirtyRef.current) void saveRef.current(); };
        const offline = () => { if (dirtyRef.current) setSaveState('offline'); };
        window.addEventListener('online', online);
        window.addEventListener('offline', offline);
        return () => {
            window.removeEventListener('online', online);
            window.removeEventListener('offline', offline);
        };
    }, []);

    // Closing the tab or switching page: keep the text on the device and try one last save.
    useEffect(() => {
        const keep = () => {
            if (dirtyRef.current) {
                if (draftTimer.current) clearTimeout(draftTimer.current);
                writeDraft();
            }
        };
        const hidden = () => {
            if (document.visibilityState === 'hidden') {
                keep();
                if (dirtyRef.current) void saveRef.current();
            }
        };
        window.addEventListener('pagehide', keep);
        document.addEventListener('visibilitychange', hidden);
        return () => {
            window.removeEventListener('pagehide', keep);
            document.removeEventListener('visibilitychange', hidden);
            keep();
            if (dirtyRef.current) void saveRef.current();
            [saveTimer, draftTimer, retryTimer, noticeTimer, wordsTimer].forEach(t => { if (t.current) clearTimeout(t.current); });
        };
    }, [writeDraft]);

    // ===== Another device =====
    const reloadFromServer = useCallback(async (why: 'other-device' | 'restore') => {
        if (!editor) return;
        const fresh = await getPage(supabase, page.id);
        if (!fresh) {
            goneRef.current = true;
            onGone('deleted');
            return;
        }
        if (dirtyRef.current && why === 'other-device') return;
        editor.chain().setMeta('notive-load', true).setMeta('addToHistory', false).setContent(cleanDoc(fresh.content), { emitUpdate: false }).run();
        titleRef.current = fresh.title;
        setTitle(fresh.title);
        revisionRef.current = fresh.revision;
        setSavedAt(fresh.updated_at);
        dirtyRef.current = false;
        clearDraft(userId, page.id);
        setSaveState(readOnlyRef.current ? 'readonly' : 'saved');
        recount();
        recountWords();
        onSaved(page.id, { title: fresh.title, updated_at: fresh.updated_at, char_count: fresh.char_count, revision: fresh.revision });
        if (why === 'other-device') flashNotice('This page was changed on another device, so it’s been reloaded with the latest version.', 'info', 10000);
    }, [editor, supabase, page.id, userId, onGone, onSaved, recount, recountWords, flashNotice]);

    useEffect(() => {
        if (!editor) return;
        let stopped = false;
        const check = async () => {
            if (stopped || goneRef.current || savingRef.current || document.visibilityState === 'hidden') return;
            try {
                const rev = await getPageRevision(supabase, page.id);
                if (stopped) return;
                if (!rev || rev.deleted) {
                    goneRef.current = true;
                    onGone(rev ? 'deleted' : 'missing');
                    return;
                }
                if (rev.revision > revisionRef.current) {
                    // With unsaved typing here, this device's save wins (latest save wins).
                    if (dirtyRef.current) void saveRef.current();
                    else await reloadFromServer('other-device');
                }
            } catch {
                /* offline: try again later */
            }
        };
        const id = setInterval(check, POLL_MS);
        const onFocus = () => void check();
        window.addEventListener('focus', onFocus);
        const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            stopped = true;
            clearInterval(id);
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [editor, supabase, page.id, onGone, reloadFromServer]);

    // "Edited 5 min ago" keeps up.
    useEffect(() => {
        const id = setInterval(() => setTick(t => t + 1), 60000);
        return () => clearInterval(id);
    }, []);

    handleRef.current = {
        flush: async () => {
            if (draftTimer.current) clearTimeout(draftTimer.current);
            if (dirtyRef.current) writeDraft();
            // Wait for a save in flight, then save what's left.
            for (let i = 0; i < 50 && savingRef.current; i++) await new Promise(r => setTimeout(r, 100));
            if (dirtyRef.current) await saveRef.current();
        },
        applyRename: (t, revision) => {
            titleRef.current = t;
            setTitle(t);
            revisionRef.current = Math.max(revisionRef.current, revision);
        },
        reload: () => reloadFromServer('restore'),
    };

    // ===== Title =====
    const onTitleChange = (value: string) => {
        if (readOnlyRef.current) return;
        let next = value.replace(/[\r\n]+/g, ' ');
        const room = limitChars - bodyChars;
        if (charLength(cleanTitle(next)) > room && charLength(next) > charLength(titleRef.current)) {
            const cut = sliceChars(next, Math.max(room, charLength(cleanTitle(titleRef.current))));
            if (cut === titleRef.current) {
                hitLimit();
                return;
            }
            next = cut;
            hitLimit();
        }
        next = sliceChars(next, LIMITS.title);
        titleRef.current = next;
        setTitle(next);
        onChange();
    };

    // ===== Equations =====
    const budgetLeft = () => (editor ? limitChars - titleChars() - pmChars(editor.state.doc) : 0);

    hooks.current.openEquation = (mode, byDollar, latex = '') => {
        if (!editor || readOnlyRef.current) return;
        const { from, to } = editor.state.selection;
        if (budgetLeft() - charLength(latex) < 1) {
            hitLimit();
            if (byDollar && budgetLeft() >= 1) editor.chain().focus().insertContent('$').run();
            return;
        }
        setEq({ mode, latex, range: { from, to }, byDollar });
    };
    hooks.current.editMath = (pos, node) => {
        if (readOnlyRef.current) return;
        setEq({ mode: node.type.name === 'blockMath' ? 'block' : 'inline', latex: String(node.attrs.latex || ''), range: { from: pos, to: pos + node.nodeSize }, editPos: pos });
    };
    hooks.current.openLink = () => { if (!readOnlyRef.current) setLinkOpen(true); };
    hooks.current.openFind = () => setFindOpen(true);
    hooks.current.slashAction = a => {
        if (a === 'equation') hooks.current.openEquation('inline');
        else if (a === 'equation-block') hooks.current.openEquation('block');
        else if (a === 'chemistry') hooks.current.openEquation('inline', false, '\\ce{}');
        else if (a === 'link') setLinkOpen(true);
        else if (a === 'page-link') setPageLinkOpen(true);
        else if (a === 'symbol' && editor) {
            const c = editor.view.coordsAtPos(editor.state.selection.from);
            setSymbolAt({ top: c.bottom + 6, left: c.left });
        }
    };

    const eqMax = eq ? Math.min(LIMITS.latex, budgetLeft() + (eq.editPos !== undefined ? charLength(eq.latex) : 0) - (eq.mode === 'block' && eq.editPos === undefined ? 1 : 0)) : LIMITS.latex;

    const saveEquation = (latex: string, mode: EqMode) => {
        if (!editor || !eq) return;
        if (eq.editPos !== undefined) {
            const node = editor.state.doc.nodeAt(eq.editPos);
            if (node && (node.type.name === 'inlineMath' || node.type.name === 'blockMath')) {
                editor.chain().focus().command(({ tr }) => {
                    tr.setNodeMarkup(eq.editPos!, undefined, { ...node.attrs, latex });
                    return true;
                }).run();
            }
        } else {
            const node = mode === 'block' ? { type: 'blockMath', attrs: { latex } } : { type: 'inlineMath', attrs: { latex } };
            const ok = editor.chain().focus().insertContentAt(eq.range, node).run();
            if (!ok) return;
        }
        setEq(null);
    };

    const cancelEquation = (literalDollar: boolean) => {
        if (editor && eq && literalDollar) editor.chain().focus().insertContentAt(eq.range, '$').run();
        else editor?.commands.focus();
        setEq(null);
    };

    const deleteEquation = () => {
        if (editor && eq?.editPos !== undefined) {
            editor.chain().focus().deleteRange(eq.range).run();
        }
        setEq(null);
    };

    const onToolbar = (a: ToolbarAction, anchor?: HTMLElement) => {
        if (a === 'link') setLinkOpen(true);
        else if (a === 'page-link') setPageLinkOpen(true);
        else if (a === 'equation') hooks.current.openEquation('inline');
        else if (a === 'chemistry') hooks.current.openEquation('inline', false, '\\ce{}');
        else if (a === 'find') setFindOpen(true);
        else if (a === 'symbol' && anchor) {
            const r = anchor.getBoundingClientRect();
            setSymbolAt({ top: r.bottom + 6, left: Math.min(r.left, window.innerWidth - 350) });
        }
    };

    const insertPageLink = (p: PageMeta) => {
        if (!editor) return;
        const href = pageLink(p.id);
        if (editor.state.selection.empty) {
            editor.chain().focus().insertContent({ type: 'text', text: pageTitle(p), marks: [{ type: 'link', attrs: { href } }] }).insertContent(' ').run();
        } else {
            editor.chain().focus().setLink({ href }).run();
        }
        setPageLinkOpen(false);
    };

    // ===== Render =====
    const totalChars = bodyChars + charLength(cleanTitle(title));
    const left = Math.max(0, limitChars - totalChars);
    const atLimit = free && left === 0;

    const label = (() => {
        switch (saveState) {
            case 'saving': return <><Loader2 size={13} className="nv-spin" /> Saving…</>;
            case 'unsaved': return <>Editing…</>;
            case 'offline': return <><CloudOff size={13} /> Offline, will save</>;
            case 'error': return <><AlertTriangle size={13} /> Not saved yet</>;
            case 'readonly': return <><Lock size={13} /> Read-only</>;
            default: return <><Check size={13} /> Saved</>;
        }
    })();

    return (
        <div className={`nv-page${readOnly ? ' readonly' : ''}`}>
            <div className="nv-page-head">
                <div className="nv-crumbs" title={folderPath || 'Notebook'}>{folderPath || 'Notebook'}</div>
                <div className="nv-page-head-right">
                    <span className="nv-edited" title={new Date(savedAt).toLocaleString()}>Edited {timeAgo(savedAt)}</span>
                    {headerActions}
                </div>
            </div>

            <textarea
                className="nv-title"
                value={title}
                rows={1}
                placeholder="Untitled"
                aria-label="Page title"
                readOnly={readOnly}
                maxLength={LIMITS.title}
                onChange={e => onTitleChange(e.target.value)}
                onKeyDown={e => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        editor?.commands.focus('start');
                    }
                }}
                ref={el => {
                    if (el) {
                        el.style.height = 'auto';
                        el.style.height = `${el.scrollHeight}px`;
                    }
                }}
                dir="auto"
            />

            {notice && (
                <div className={`nv-notice ${notice.tone}`} role="status">
                    <span>{notice.text}</span>
                    <button type="button" className="nv-notice-x" onClick={() => setNotice(null)} aria-label="Dismiss"><X size={14} /></button>
                </div>
            )}

            {editor && !readOnly && <Toolbar editor={editor} onAction={onToolbar} />}
            {editor && findOpen && <FindBar editor={editor} onClose={() => { setFindOpen(false); editor.commands.focus(); }} />}

            <div className="nv-editor-area" onClick={e => {
                // A click in the empty space under the text puts the cursor at the end.
                if (editor && e.target === e.currentTarget && !readOnly) editor.commands.focus('end');
            }}>
                <EditorContent editor={editor} />
            </div>

            {editor && (
                <BubbleMenu
                    editor={editor}
                    pluginKey="notiveLinkBubble"
                    shouldShow={({ editor: e }) => e.isActive('link')}
                    options={{ placement: 'bottom-start', offset: 6 }}
                >
                    <div className="nv-bubble">
                        {(() => {
                            const href = String(editor.getAttributes('link').href || '');
                            const pid = linkedPageId(href);
                            const target = pid ? pages.find(p => p.id === pid) : null;
                            return (
                                <>
                                    <button type="button" className="nv-bubble-link" onClick={() => openHref(href)} title={pid ? 'Open the page' : href}>
                                        <ExternalLink size={14} />
                                        <span>{pid ? (target ? pageTitle(target) : 'Page not found') : href.replace(/^https?:\/\/|^mailto:/, '')}</span>
                                    </button>
                                    {!readOnly && !pid && <button type="button" className="nv-tb-btn" onClick={() => setLinkOpen(true)} title="Edit link" aria-label="Edit link"><Pencil size={14} /></button>}
                                    {!readOnly && <button type="button" className="nv-tb-btn" onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()} title="Remove link" aria-label="Remove link"><Unlink size={14} /></button>}
                                </>
                            );
                        })()}
                    </div>
                </BubbleMenu>
            )}

            <div className="nv-footer">
                <span className={`nv-save ${saveState}`} aria-live="polite">{label}</span>
                <span className="nv-counts">{words.toLocaleString()} word{words === 1 ? '' : 's'} · {totalChars.toLocaleString()} character{totalChars === 1 ? '' : 's'}</span>
                {free && (
                    <span className={`nv-free-counter${atLimit ? ' full' : left <= 30 ? ' low' : ''}`} title={`Free pages hold ${limitChars} characters, counting the title, spaces and new lines.`}>
                        <span className="nv-free-bar"><span style={{ width: `${Math.min(100, (totalChars / limitChars) * 100)}%` }} /></span>
                        {left} of {limitChars} characters left
                    </span>
                )}
            </div>
            {free && (atLimit || limitHit) && (
                <div className="nv-upgrade-line">
                    You’ve reached the {limitChars}-character limit for free pages. <Link href="/upgrade#plans">Upgrade</Link> to write without limits.
                </div>
            )}

            {fraction && !eq && (
                <button
                    type="button"
                    className="nv-fraction-offer"
                    style={{ top: fraction.top, left: fraction.left }}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => editor && acceptFraction(editor.view)}
                >
                    Make {fraction.offer.num}/{fraction.offer.den} a stacked fraction <kbd>Tab</kbd>
                </button>
            )}
            {slash && <SlashPopup state={slash} selected={slashIndex} onHover={i => { slashIndexRef.current = i; setSlashIndex(i); }} />}

            {eq && (
                <EquationBuilder
                    initialLatex={eq.latex}
                    initialMode={eq.mode}
                    editing={eq.editPos !== undefined}
                    openedByDollar={eq.byDollar}
                    maxLength={Math.max(1, eqMax)}
                    onSave={saveEquation}
                    onCancel={cancelEquation}
                    onDelete={deleteEquation}
                />
            )}
            {editor && linkOpen && <LinkDialog editor={editor} onClose={() => setLinkOpen(false)} />}
            {editor && pageLinkOpen && (
                <PageLinkPicker pages={pages} currentId={page.id} paths={paths} onPick={insertPageLink} onClose={() => { setPageLinkOpen(false); editor.commands.focus(); }} />
            )}
            {editor && symbolAt && (
                <div style={{ position: 'fixed', top: symbolAt.top, left: Math.max(8, symbolAt.left), zIndex: 1100 }}>
                    <SymbolPicker
                        onPick={s => { editor.chain().focus().insertContent(s.char).run(); }}
                        onClose={() => setSymbolAt(null)}
                    />
                </div>
            )}
        </div>
    );
}
