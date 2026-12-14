'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { EditorContent, useEditor } from '@tiptap/react';
import { X, Folder, FileText, RotateCcw, Trash2, Loader2, Search as SearchIcon, Pin, Link2, History } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import {
    BinEntry, SearchHit, SUBJECTS, Subject, VersionMeta, emptyBin, getBin, getVersionContent, getVersions,
    restoreBatch, restoreVersion, search, asNotiveError, NotiveStatus,
} from '@/lib/notive/api';
import { cleanDoc, DocNode } from '@/lib/notive/doc';
import { TreeIndex, flatFolders, folderPath, pageTitle } from '@/lib/notive/tree';
import { daysUntil, formatDateTime, purgeDate, timeAgo } from '@/lib/notive/format';
import { readOnlyExtensions } from './editor/extensions';

// ===== Generic dialogs =====

export function ConfirmDialog({ title, body, confirm, danger, onConfirm, onCancel, busy }: {
    title: string;
    body: React.ReactNode;
    confirm: string;
    danger?: boolean;
    busy?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const ref = useRef<HTMLButtonElement>(null);
    useEffect(() => { ref.current?.focus(); }, []);
    return (
        <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }} onKeyDown={e => { if (e.key === 'Escape') onCancel(); }}>
            <div className="nv-dialog" role="alertdialog" aria-modal="true" aria-label={title}>
                <div className="nv-dialog-head"><h3>{title}</h3></div>
                <div className="nv-dialog-body">{body}</div>
                <div className="nv-dialog-actions">
                    <span style={{ flex: 1 }} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>Cancel</button>
                    <button ref={ref} type="button" className={`btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
                        {busy && <Loader2 size={14} className="nv-spin" />} {confirm}
                    </button>
                </div>
            </div>
        </div>
    );
}

export function MoveDialog({ index, item, name, onMove, onClose, canPlace }: {
    index: TreeIndex;
    item: { kind: 'folder' | 'page'; id: string };
    name: string;
    canPlace: (target: string | null) => string | null;
    onMove: (target: string | null) => void;
    onClose: () => void;
}) {
    const list = flatFolders(index);
    const current = item.kind === 'page' ? null : index.folders.get(item.id)?.parent_id ?? null;
    return (
        <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
            <div className="nv-dialog" role="dialog" aria-modal="true" aria-label="Move to">
                <div className="nv-dialog-head">
                    <h3>Move “{name}” to…</h3>
                    <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
                </div>
                <div className="nv-pick-list">
                    {[{ folder: null, level: 0 } as { folder: null; level: number }, ...list].map(({ folder, level }) => {
                        const id = folder?.id ?? null;
                        const why = canPlace(id);
                        const here = item.kind === 'folder' ? id === current : false;
                        return (
                            <button
                                key={id ?? 'root'}
                                type="button"
                                className="nv-pick-item"
                                style={{ paddingInlineStart: 12 + level * 16 }}
                                disabled={!!why || here}
                                title={why ?? undefined}
                                onClick={() => onMove(id)}
                            >
                                <Folder size={15} />
                                <span className="nv-pick-title">{folder ? folder.name : 'Top of the notebook'}</span>
                                {why && <span className="nv-pick-path">{why}</span>}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}

// ===== Welcome =====

export function Welcome({ status, onStart, onDismiss }: { status: NotiveStatus; onStart: () => void; onDismiss: () => void }) {
    return (
        <div className="nv-welcome">
            <h2>Welcome to Notive</h2>
            <p>Your own notebook for everything you study. Only you can see it.</p>
            <ul>
                <li><strong>Folders for each subject</strong> are ready on the left: Biology, Chemistry, Physics, Math, Logic and General Knowledge. Rename them, delete them, or add your own (up to 4 levels deep).</li>
                <li><strong>Write with real science tools:</strong> type <kbd>$</kbd> for an equation, use the chemistry buttons for H₂SO₄ and reactions, and the Ω button for Greek letters and symbols.</li>
                <li><strong>Type <kbd>/</kbd></strong> for headings, checklists, tables, coloured boxes and collapsible sections.</li>
                <li><strong>No save button:</strong> your notes save as you type, even if the connection drops for a moment.</li>
                <li><strong>Export as PDF</strong> any page, a folder or the whole notebook.</li>
            </ul>
            {status.access === 'free' && (
                <p className="nv-welcome-free">
                    Free accounts get {status.limits.pages} pages of up to {status.limits.chars} characters each.{' '}
                    <Link href="/upgrade#plans">Upgrade</Link> for unlimited notes.
                </p>
            )}
            <div className="nv-welcome-actions">
                <button type="button" className="btn btn-primary" onClick={onStart}>Start my first page</button>
                <button type="button" className="btn btn-ghost" onClick={onDismiss}>Got it</button>
            </div>
        </div>
    );
}

// ===== Side panel frame =====

function SidePanel({ title, icon, onClose, children }: { title: string; icon: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    return (
        <aside className="nv-side" aria-label={title}>
            <div className="nv-side-head">
                {icon}
                <h3>{title}</h3>
                <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
            </div>
            <div className="nv-side-body">{children}</div>
        </aside>
    );
}

// ===== Bin =====

export function BinPanel({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
    const supabase = useSupabase();
    const [items, setItems] = useState<BinEntry[] | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<{ batch?: string; label: string } | null>(null);

    const load = () => {
        getBin(supabase).then(setItems).catch(e => setError(asNotiveError(e).message));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(load, []);

    const restore = async (b: BinEntry) => {
        setBusy(b.batch);
        try {
            await restoreBatch(supabase, b.batch);
            setItems(list => list?.filter(x => x.batch !== b.batch) ?? null);
            onChanged();
        } catch (e) {
            setError(asNotiveError(e).message);
        } finally {
            setBusy(null);
        }
    };

    const forget = async (batch?: string) => {
        setBusy(batch ?? 'all');
        try {
            await emptyBin(supabase, batch);
            setItems(list => (batch ? list?.filter(x => x.batch !== batch) ?? null : []));
            onChanged();
        } catch (e) {
            setError(asNotiveError(e).message);
        } finally {
            setBusy(null);
            setConfirm(null);
        }
    };

    const describe = (b: BinEntry) => {
        if (b.kind === 'folder') {
            const extra = b.folders > 1 ? `, ${b.folders - 1} folder${b.folders > 2 ? 's' : ''} inside` : '';
            return `${b.pages} page${b.pages === 1 ? '' : 's'}${extra}`;
        }
        return 'Page';
    };

    return (
        <SidePanel title="Bin" icon={<Trash2 size={18} />} onClose={onClose}>
            <p className="nv-muted">Deleted pages and folders stay here for 30 days, then they’re gone for good.</p>
            {error && <p className="nv-error">{error}</p>}
            {items === null && !error && <div className="nv-loading"><Loader2 size={20} className="nv-spin" /></div>}
            {items?.length === 0 && <p className="nv-muted nv-center">The bin is empty.</p>}
            {items && items.length > 0 && (
                <>
                    <div className="nv-bin-list">
                        {items.map(b => {
                            const days = daysUntil(purgeDate(b.deleted_at));
                            return (
                                <div key={b.batch} className="nv-bin-item">
                                    <span className="nv-row-icon">{b.kind === 'folder' ? <Folder size={15} /> : <FileText size={15} />}</span>
                                    <div className="nv-bin-text">
                                        <strong dir="auto">{b.name?.trim() || 'Untitled'}</strong>
                                        <span>{describe(b)} · deleted {timeAgo(b.deleted_at)} · {days === 0 ? 'goes today' : `${days} day${days === 1 ? '' : 's'} left`}</span>
                                    </div>
                                    <div className="nv-bin-actions">
                                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => restore(b)} disabled={!!busy}>
                                            {busy === b.batch ? <Loader2 size={14} className="nv-spin" /> : <RotateCcw size={14} />} Restore
                                        </button>
                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm({ batch: b.batch, label: b.name?.trim() || 'Untitled' })} disabled={!!busy} aria-label="Delete for good" title="Delete for good">
                                            <Trash2 size={14} />
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                    <button type="button" className="btn btn-danger btn-sm nv-empty-bin" onClick={() => setConfirm({ label: '' })} disabled={!!busy}>Empty the bin</button>
                </>
            )}
            {confirm && (
                <ConfirmDialog
                    title={confirm.batch ? 'Delete for good?' : 'Empty the bin?'}
                    body={confirm.batch
                        ? <p>“{confirm.label}” will be deleted permanently. This can’t be undone.</p>
                        : <p>Everything in the bin will be deleted permanently. This can’t be undone.</p>}
                    confirm={confirm.batch ? 'Delete for good' : 'Empty the bin'}
                    danger
                    busy={!!busy}
                    onConfirm={() => forget(confirm.batch)}
                    onCancel={() => setConfirm(null)}
                />
            )}
        </SidePanel>
    );
}

// ===== Page history =====

function VersionPreview({ content }: { content: DocNode }) {
    const extensions = useMemo(() => readOnlyExtensions(), []);
    const editor = useEditor({ immediatelyRender: false, editable: false, extensions, content: cleanDoc(content) }, [content]);
    return <div className="nv-version-preview"><EditorContent editor={editor} /></div>;
}

export function HistoryPanel({ pageId, readOnly, onClose, onRestored, beforeRestore }: {
    pageId: string;
    readOnly: boolean;
    onClose: () => void;
    beforeRestore: () => Promise<void>;
    onRestored: () => void;
}) {
    const supabase = useSupabase();
    const [versions, setVersions] = useState<VersionMeta[] | null>(null);
    const [picked, setPicked] = useState<VersionMeta | null>(null);
    const [content, setContent] = useState<DocNode | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        getVersions(supabase, pageId).then(setVersions).catch(e => setError(asNotiveError(e).message));
    }, [supabase, pageId]);

    useEffect(() => {
        setContent(null);
        if (!picked) return;
        getVersionContent(supabase, picked.id).then(setContent).catch(e => setError(asNotiveError(e).message));
    }, [supabase, picked]);

    const restore = async () => {
        if (!picked) return;
        setBusy(true);
        try {
            await beforeRestore();
            await restoreVersion(supabase, picked.id);
            onRestored();
            onClose();
        } catch (e) {
            setError(asNotiveError(e).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <SidePanel title="Page history" icon={<History size={18} />} onClose={onClose}>
            <p className="nv-muted">Earlier versions of this page from the last 24 hours. Restoring one keeps the current text as a version too.</p>
            {error && <p className="nv-error">{error}</p>}
            {versions === null && !error && <div className="nv-loading"><Loader2 size={20} className="nv-spin" /></div>}
            {versions?.length === 0 && <p className="nv-muted nv-center">No earlier versions yet. They’re kept as you edit, about every 10 minutes.</p>}
            {versions && versions.length > 0 && (
                <div className="nv-version-list">
                    {versions.map(v => (
                        <button key={v.id} type="button" className={`nv-version${picked?.id === v.id ? ' on' : ''}`} onClick={() => setPicked(v)}>
                            <strong>{formatDateTime(v.saved_at)}</strong>
                            <span dir="auto">{v.title.trim() || 'Untitled'} · {v.char_count.toLocaleString()} characters</span>
                        </button>
                    ))}
                </div>
            )}
            {picked && (
                <div className="nv-version-detail">
                    {content ? <VersionPreview content={content} /> : <div className="nv-loading"><Loader2 size={20} className="nv-spin" /></div>}
                    {!readOnly && (
                        <button type="button" className="btn btn-primary btn-sm" onClick={restore} disabled={busy || !content}>
                            {busy ? <Loader2 size={14} className="nv-spin" /> : <RotateCcw size={14} />} Restore this version
                        </button>
                    )}
                </div>
            )}
        </SidePanel>
    );
}

// ===== Search =====

export function SearchPanel({ index, onOpen, onClose }: { index: TreeIndex; onOpen: (id: string) => void; onClose: () => void }) {
    const supabase = useSupabase();
    const [q, setQ] = useState('');
    const [folderId, setFolderId] = useState<string>('');
    const [subject, setSubject] = useState<Subject | ''>('');
    const [pinned, setPinned] = useState(false);
    const [linked, setLinked] = useState(false);
    const [hits, setHits] = useState<SearchHit[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const ref = useRef<HTMLInputElement>(null);
    const folders = useMemo(() => flatFolders(index), [index]);

    useEffect(() => { ref.current?.focus(); }, []);

    useEffect(() => {
        const any = q.trim() || folderId || subject || pinned || linked;
        if (!any) {
            setHits(null);
            return;
        }
        let stale = false;
        const t = setTimeout(async () => {
            setBusy(true);
            setError('');
            try {
                const res = await search(supabase, q.trim(), { folderId: folderId || null, subject: subject || null, pinned, linked });
                if (!stale) setHits(res);
            } catch (e) {
                if (!stale) setError(asNotiveError(e).message);
            } finally {
                if (!stale) setBusy(false);
            }
        }, 250);
        return () => { stale = true; clearTimeout(t); };
    }, [supabase, q, folderId, subject, pinned, linked]);

    const mark = (text: string) => {
        const needle = q.trim();
        if (!needle) return text;
        const i = text.toLowerCase().indexOf(needle.toLowerCase());
        if (i === -1) return text;
        return <>{text.slice(0, i)}<mark>{text.slice(i, i + needle.length)}</mark>{text.slice(i + needle.length)}</>;
    };

    return (
        <SidePanel title="Search notes" icon={<SearchIcon size={18} />} onClose={onClose}>
            <input ref={ref} className="input" value={q} onChange={e => setQ(e.target.value)} placeholder="Search titles and text" aria-label="Search notes" type="search" />
            <div className="nv-filters">
                <select className="input select" value={folderId} onChange={e => setFolderId(e.target.value)} aria-label="Folder">
                    <option value="">All folders</option>
                    {folders.map(({ folder, level }) => (
                        <option key={folder.id} value={folder.id}>{'  '.repeat(level - 1)}{folder.name}</option>
                    ))}
                </select>
                <select className="input select" value={subject} onChange={e => setSubject(e.target.value as Subject | '')} aria-label="Subject">
                    <option value="">All subjects</option>
                    {SUBJECTS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
                <label className="nv-check"><input type="checkbox" checked={pinned} onChange={e => setPinned(e.target.checked)} /> <Pin size={13} /> Pinned only</label>
                <label className="nv-check" title="Pages made from a lesson or a question"><input type="checkbox" checked={linked} onChange={e => setLinked(e.target.checked)} /> <Link2 size={13} /> Linked to a lesson or question</label>
            </div>
            {error && <p className="nv-error">{error}</p>}
            {busy && hits === null && <div className="nv-loading"><Loader2 size={20} className="nv-spin" /></div>}
            {hits && hits.length === 0 && <p className="nv-muted nv-center">No pages match.</p>}
            {hits && hits.length > 0 && (
                <div className="nv-hits">
                    {hits.map(hit => (
                        <button key={hit.page_id} type="button" className="nv-hit" onClick={() => onOpen(hit.page_id)}>
                            <span className="nv-hit-path">{folderPath(index, hit.folder_id) || 'Notebook'}</span>
                            <strong dir="auto">{mark(pageTitle(hit))}{hit.pinned && <Pin size={11} className="nv-row-pin" />}</strong>
                            {hit.line && <span className="nv-hit-line" dir="auto">{mark(hit.line)}</span>}
                            <span className="nv-hit-when">Edited {timeAgo(hit.updated_at)}</span>
                        </button>
                    ))}
                    {hits.length >= 50 && <p className="nv-muted">Showing the first 50. Add more words to narrow it down.</p>}
                </div>
            )}
        </SidePanel>
    );
}
