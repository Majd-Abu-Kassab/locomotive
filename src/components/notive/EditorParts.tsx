'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import { ChevronDown, ChevronUp, FileText, X } from 'lucide-react';
import type { PageMeta } from '@/lib/notive/api';
import { pageTitle } from '@/lib/notive/tree';
import { getFindState } from './editor/FindInPage';
import type { SlashItem, SlashMenuState } from './editor/SlashMenu';

// Smaller pieces of the page editor: link dialogs, find bar, the / menu.

/** Adds https:// to "example.com"; null when it isn't a web or email address. */
export function normaliseUrl(raw: string): string | null {
    const s = raw.trim();
    if (!s) return null;
    if (/^(https?:\/\/|mailto:)/i.test(s)) return s;
    if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(s)) return `mailto:${s}`;
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#].*)?$/i.test(s)) return `https://${s}`;
    return null;
}

export function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
    const existing = (editor.getAttributes('link').href as string | undefined) ?? '';
    const hasSelection = !editor.state.selection.empty;
    const [url, setUrl] = useState(existing.startsWith('/notive') ? '' : existing);
    const [text, setText] = useState('');
    const [error, setError] = useState('');
    const ref = useRef<HTMLInputElement>(null);

    useEffect(() => { ref.current?.focus(); }, []);

    const save = () => {
        const href = normaliseUrl(url);
        if (!href) {
            setError('Enter a web address, like example.com, or an email address.');
            return;
        }
        const chain = editor.chain().focus();
        if (editor.isActive('link')) chain.extendMarkRange('link').setLink({ href }).run();
        else if (hasSelection) chain.setLink({ href }).run();
        else chain.insertContent({ type: 'text', text: text.trim() || href.replace(/^mailto:/, ''), marks: [{ type: 'link', attrs: { href } }] }).run();
        onClose();
    };

    const remove = () => {
        editor.chain().focus().extendMarkRange('link').unsetLink().run();
        onClose();
    };

    return (
        <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
            <form className="nv-dialog" onSubmit={e => { e.preventDefault(); save(); }} role="dialog" aria-modal="true" aria-label="Web link">
                <div className="nv-dialog-head">
                    <h3>{existing ? 'Edit link' : 'Add a web link'}</h3>
                    <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
                </div>
                <label className="nv-field">
                    <span>Web address</span>
                    <input ref={ref} className="input" value={url} onChange={e => { setUrl(e.target.value); setError(''); }}
                        placeholder="example.com" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                        onKeyDown={e => { if (e.key === 'Escape') onClose(); }} />
                </label>
                {!hasSelection && !editor.isActive('link') && (
                    <label className="nv-field">
                        <span>Text to show (optional)</span>
                        <input className="input" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') onClose(); }} />
                    </label>
                )}
                {error && <p className="nv-error">{error}</p>}
                <div className="nv-dialog-actions">
                    {existing && <button type="button" className="btn btn-danger btn-sm" onClick={remove}>Remove link</button>}
                    <span style={{ flex: 1 }} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
                    <button type="submit" className="btn btn-primary btn-sm">Save</button>
                </div>
            </form>
        </div>
    );
}

export function PageLinkPicker({ pages, currentId, paths, onPick, onClose }: {
    pages: PageMeta[];
    currentId: string;
    paths: Map<string, string>;
    onPick: (p: PageMeta) => void;
    onClose: () => void;
}) {
    const [q, setQ] = useState('');
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => { ref.current?.focus(); }, []);
    const list = useMemo(() => {
        const needle = q.trim().toLowerCase();
        return pages
            .filter(p => p.id !== currentId && (!needle || pageTitle(p).toLowerCase().includes(needle)))
            .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
            .slice(0, 60);
    }, [pages, q, currentId]);

    return (
        <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
            <div className="nv-dialog" role="dialog" aria-modal="true" aria-label="Link to a page">
                <div className="nv-dialog-head">
                    <h3>Link to a page</h3>
                    <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
                </div>
                <input ref={ref} className="input" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a page by title"
                    onKeyDown={e => {
                        if (e.key === 'Escape') onClose();
                        if (e.key === 'Enter' && list[0]) onPick(list[0]);
                    }} />
                <div className="nv-pick-list">
                    {list.length === 0 && <p className="nv-muted">{pages.length <= 1 ? 'There are no other pages yet.' : 'No page with that title.'}</p>}
                    {list.map(p => (
                        <button key={p.id} type="button" className="nv-pick-item" onClick={() => onPick(p)}>
                            <FileText size={15} />
                            <span className="nv-pick-title">{pageTitle(p)}</span>
                            {paths.get(p.id) && <span className="nv-pick-path">{paths.get(p.id)}</span>}
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
}

/** The selected words, to search for straight away. */
function selectedText(editor: Editor): string {
    const { from, to, empty } = editor.state.selection;
    const sel = empty ? '' : editor.state.doc.textBetween(from, to, ' ').slice(0, 100);
    return sel.includes('\n') ? '' : sel;
}

export function FindBar({ editor, onClose }: { editor: Editor; onClose: () => void }) {
    const [q, setQ] = useState(() => selectedText(editor));
    const ref = useRef<HTMLInputElement>(null);
    const info = useEditorState({
        editor,
        selector: ({ editor: e }) => {
            const f = getFindState(e.state);
            return { count: f?.matches.length ?? 0, current: f?.current ?? -1 };
        },
    });

    useEffect(() => {
        // Start with the selected word, if any.
        const sel = selectedText(editor);
        if (sel) editor.commands.setFindQuery(sel);
        ref.current?.focus();
        ref.current?.select();
        return () => { editor.commands.clearFind(); };
    }, [editor]);

    return (
        <div className="nv-findbar" role="search">
            <input
                ref={ref}
                className="input"
                value={q}
                placeholder="Find in page"
                aria-label="Find in page"
                onChange={e => { setQ(e.target.value); editor.commands.setFindQuery(e.target.value); }}
                onKeyDown={e => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (e.shiftKey) editor.commands.findPrevious(); else editor.commands.findNext();
                    }
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        onClose();
                    }
                }}
            />
            <span className="nv-find-count" aria-live="polite">{q ? (info.count ? `${info.current + 1} of ${info.count}${info.count >= 1000 ? '+' : ''}` : 'No matches') : ''}</span>
            <button type="button" className="nv-tb-btn" onClick={() => editor.commands.findPrevious()} disabled={!info.count} title="Previous (Shift+Enter)" aria-label="Previous match"><ChevronUp size={16} /></button>
            <button type="button" className="nv-tb-btn" onClick={() => editor.commands.findNext()} disabled={!info.count} title="Next (Enter)" aria-label="Next match"><ChevronDown size={16} /></button>
            <button type="button" className="nv-tb-btn" onClick={onClose} title="Close (Esc)" aria-label="Close find"><X size={16} /></button>
        </div>
    );
}

export function SlashPopup({ state, selected, onHover }: { state: SlashMenuState; selected: number; onHover: (i: number) => void }) {
    const listRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>(`[data-i="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [selected]);
    if (!state.rect || typeof document === 'undefined') return null;
    const r = state.rect;
    const h = Math.min(320, state.items.length * 44 + 16);
    const below = r.bottom + h + 8 < window.innerHeight;
    const top = below ? r.bottom + 6 : Math.max(8, r.top - h - 6);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 268));
    return createPortal(
        <div className="nv-slash" ref={listRef} style={{ top, left }} role="listbox" aria-label="Add a block">
            {state.items.length === 0 && <div className="nv-slash-empty">Nothing matches</div>}
            {state.items.map((item: SlashItem, i: number) => (
                <button
                    key={item.id}
                    type="button"
                    data-i={i}
                    role="option"
                    aria-selected={i === selected}
                    className={`nv-slash-item${i === selected ? ' on' : ''}`}
                    onMouseDown={e => e.preventDefault()}
                    onMouseEnter={() => onHover(i)}
                    onClick={() => state.pick(item)}
                >
                    <span className="nv-slash-label">{item.label}</span>
                    <span className="nv-slash-hint">{item.hint}</span>
                </button>
            ))}
        </div>,
        document.body,
    );
}
