'use client';

import { useEffect, useRef, useState } from 'react';
import {
    ChevronRight, Folder, FolderOpen, FileText, MoreHorizontal, Pin, Plus, FolderPlus, Pencil, Copy, MoveRight,
    ArrowUp, ArrowDown, Printer, Trash2, Clock,
} from 'lucide-react';
import type { FolderRow, PageMeta, PageSort } from '@/lib/notive/api';
import { TreeIndex, pageTitle } from '@/lib/notive/tree';
import { Menu, MenuItem, MenuDivider } from './Menu';

export type DropWhere = 'before' | 'after' | 'inside';
export interface DragItem { kind: 'folder' | 'page'; id: string }

export interface TreeHandlers {
    openPage: (id: string) => void;
    newPage: (folderId: string | null) => void;
    newFolder: (parentId: string | null) => void;
    rename: (kind: 'folder' | 'page', id: string, name: string) => void;
    duplicate: (id: string) => void;
    togglePin: (p: PageMeta) => void;
    moveTo: (item: DragItem) => void;
    moveStep: (item: DragItem, dir: -1 | 1) => void;
    drop: (item: DragItem, targetKind: 'folder' | 'page' | 'root', targetId: string | null, where: DropWhere) => void;
    canDrop: (item: DragItem, targetKind: 'folder' | 'page', targetId: string, where: DropWhere) => boolean;
    remove: (kind: 'folder' | 'page', id: string) => void;
    exportPdf: (kind: 'folder' | 'page', id: string) => void;
    toggleFolder: (id: string) => void;
}

interface Props {
    index: TreeIndex;
    pinned: PageMeta[];
    recent: PageMeta[];
    selectedId: string | null;
    collapsed: Set<string>;
    sort: PageSort;
    readOnly: boolean;
    canAddPage: boolean;
    addPageReason?: string;
    folderLevels: Map<string, number>;
    drafts: Set<string>;
    renaming: { kind: 'folder' | 'page'; id: string } | null;
    setRenaming: (r: { kind: 'folder' | 'page'; id: string } | null) => void;
    h: TreeHandlers;
}

function RenameInput({ initial, max, onDone }: { initial: string; max: number; onDone: (v: string | null) => void }) {
    const [v, setV] = useState(initial);
    const ref = useRef<HTMLInputElement>(null);
    const done = useRef(false);
    useEffect(() => {
        ref.current?.focus();
        ref.current?.select();
    }, []);
    const finish = (value: string | null) => {
        if (done.current) return;
        done.current = true;
        onDone(value);
    };
    return (
        <input
            ref={ref}
            className="nv-rename"
            value={v}
            maxLength={max}
            aria-label="New name"
            onChange={e => setV(e.target.value)}
            onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); finish(v); }
                if (e.key === 'Escape') { e.preventDefault(); finish(null); }
            }}
            onBlur={() => finish(v)}
            onClick={e => e.stopPropagation()}
            dir="auto"
        />
    );
}

export default function NotebookTree(props: Props) {
    const { index, pinned, recent, selectedId, collapsed, sort, readOnly, canAddPage, addPageReason, folderLevels, drafts, renaming, setRenaming, h } = props;
    const [drag, setDrag] = useState<DragItem | null>(null);
    const [hint, setHint] = useState<{ id: string; where: DropWhere } | null>(null);
    const [rootHint, setRootHint] = useState(false);
    const [recentOpen, setRecentOpen] = useState(true);

    const whereFrom = (e: React.DragEvent, kind: 'folder' | 'page'): DropWhere => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const y = (e.clientY - r.top) / r.height;
        if (kind === 'folder') return y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'inside';
        return y < 0.5 ? 'before' : 'after';
    };

    const dragProps = (kind: 'folder' | 'page', id: string) => readOnly ? {} : {
        draggable: true,
        onDragStart: (e: React.DragEvent) => {
            e.stopPropagation();
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', `${kind}:${id}`);
            setDrag({ kind, id });
        },
        onDragEnd: () => { setDrag(null); setHint(null); setRootHint(false); },
        onDragOver: (e: React.DragEvent) => {
            if (!drag) return;
            const where = whereFrom(e, kind);
            if (!h.canDrop(drag, kind, id, where)) {
                setHint(null);
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            setRootHint(false);
            if (hint?.id !== id || hint.where !== where) setHint({ id, where });
        },
        onDrop: (e: React.DragEvent) => {
            if (!drag) return;
            e.preventDefault();
            e.stopPropagation();
            const where = whereFrom(e, kind);
            if (h.canDrop(drag, kind, id, where)) h.drop(drag, kind, id, where);
            setDrag(null);
            setHint(null);
        },
    };

    const hintClass = (id: string) => hint?.id === id ? ` drop-${hint.where}` : '';

    const pageRow = (p: PageMeta, level: number, where: 'tree' | 'list') => {
        const isRenaming = where === 'tree' && renaming?.kind === 'page' && renaming.id === p.id;
        return (
            <div
                key={`${where}-${p.id}`}
                className={`nv-row page${p.id === selectedId ? ' selected' : ''}${where === 'tree' ? hintClass(p.id) : ''}${drag?.id === p.id ? ' dragging' : ''}`}
                style={{ paddingInlineStart: 10 + level * 14 }}
                role="treeitem"
                aria-selected={p.id === selectedId}
                aria-level={level + 1}
                {...(where === 'tree' && !isRenaming ? dragProps('page', p.id) : {})}
                onClick={() => !isRenaming && h.openPage(p.id)}
                onDoubleClick={() => !readOnly && where === 'tree' && setRenaming({ kind: 'page', id: p.id })}
                onContextMenu={e => {
                    e.preventDefault();
                    (e.currentTarget.querySelector('.nv-row-more') as HTMLButtonElement | null)?.click();
                }}
            >
                <span className="nv-row-icon"><FileText size={15} /></span>
                {isRenaming ? (
                    <RenameInput initial={p.title} max={200} onDone={v => { setRenaming(null); if (v !== null && v !== p.title) h.rename('page', p.id, v); }} />
                ) : (
                    <button type="button" className="nv-row-label" onClick={e => { e.stopPropagation(); h.openPage(p.id); }} dir="auto">
                        {pageTitle(p)}
                    </button>
                )}
                {drafts.has(p.id) && <span className="nv-draft-dot" title="Has changes on this device that aren’t saved yet" />}
                {where === 'tree' && p.pinned && <Pin size={12} className="nv-row-pin" aria-label="Pinned" />}
                <span className="nv-row-menu" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}><PageMenu p={p} {...props} /></span>
            </div>
        );
    };

    const folderRow = (f: FolderRow, level: number): React.ReactNode => {
        const open = !collapsed.has(f.id);
        const count = index.pageCounts.get(f.id) ?? 0;
        const kids = index.childFolders.get(f.id) ?? [];
        const pages = index.childPages.get(f.id) ?? [];
        const isRenaming = renaming?.kind === 'folder' && renaming.id === f.id;
        const lvl = folderLevels.get(f.id) ?? level + 1;
        return (
            <div key={f.id} role="group">
                <div
                    className={`nv-row folder${hintClass(f.id)}${drag?.id === f.id ? ' dragging' : ''}`}
                    style={{ paddingInlineStart: 4 + level * 14 }}
                    role="treeitem"
                    aria-selected={false}
                    aria-expanded={open}
                    aria-level={level + 1}
                    {...(isRenaming ? {} : dragProps('folder', f.id))}
                    onClick={() => !isRenaming && h.toggleFolder(f.id)}
                    onDoubleClick={() => !readOnly && setRenaming({ kind: 'folder', id: f.id })}
                    onContextMenu={e => {
                        e.preventDefault();
                        (e.currentTarget.querySelector('.nv-row-more') as HTMLButtonElement | null)?.click();
                    }}
                >
                    <button type="button" className={`nv-chevron${open ? ' open' : ''}`} aria-label={open ? 'Close folder' : 'Open folder'} onClick={e => { e.stopPropagation(); h.toggleFolder(f.id); }}>
                        <ChevronRight size={14} />
                    </button>
                    <span className="nv-row-icon folder">{open ? <FolderOpen size={15} /> : <Folder size={15} />}</span>
                    {isRenaming ? (
                        <RenameInput initial={f.name} max={100} onDone={v => { setRenaming(null); if (v !== null && v.trim() && v !== f.name) h.rename('folder', f.id, v); }} />
                    ) : (
                        <span className="nv-row-label" dir="auto">{f.name}</span>
                    )}
                    <span className="nv-count" aria-label={`${count} page${count === 1 ? '' : 's'}`}>{count}</span>
                    {!readOnly && (
                        <button
                            type="button"
                            className="nv-row-add"
                            title={canAddPage ? 'New page in this folder' : addPageReason}
                            aria-label="New page in this folder"
                            disabled={!canAddPage}
                            onClick={e => { e.stopPropagation(); h.newPage(f.id); }}
                        >
                            <Plus size={14} />
                        </button>
                    )}
                    <span className="nv-row-menu" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}><FolderMenu f={f} level={lvl} {...props} /></span>
                </div>
                {open && (
                    <div role="group">
                        {kids.map(k => folderRow(k, level + 1))}
                        {pages.map(p => pageRow(p, level + 1, 'tree'))}
                        {kids.length === 0 && pages.length === 0 && (
                            <div className="nv-empty-folder" style={{ paddingInlineStart: 28 + level * 14 }}>Empty</div>
                        )}
                    </div>
                )}
            </div>
        );
    };

    const rootFolders = index.childFolders.get(null) ?? [];
    const rootPages = index.childPages.get(null) ?? [];

    return (
        <div className="nv-tree" role="tree" aria-label="Notebook">
            {pinned.length > 0 && (
                <section className="nv-tree-section">
                    <h4><Pin size={12} /> Pinned</h4>
                    {pinned.map(p => pageRow(p, 0, 'list'))}
                </section>
            )}
            {recent.length > 0 && (
                <section className="nv-tree-section">
                    <h4>
                        <button type="button" className="nv-section-toggle" onClick={() => setRecentOpen(o => !o)} aria-expanded={recentOpen}>
                            <ChevronRight size={12} className={recentOpen ? 'open' : ''} /> <Clock size={12} /> Recent
                        </button>
                    </h4>
                    {recentOpen && recent.map(p => pageRow(p, 0, 'list'))}
                </section>
            )}
            <section
                className={`nv-tree-section nv-tree-main${rootHint ? ' drop-root' : ''}`}
                onDragOver={e => {
                    if (!drag || readOnly) return;
                    e.preventDefault();
                    setHint(null);
                    setRootHint(true);
                }}
                onDragLeave={e => { if (e.currentTarget === e.target) setRootHint(false); }}
                onDrop={e => {
                    if (!drag) return;
                    e.preventDefault();
                    h.drop(drag, 'root', null, 'inside');
                    setDrag(null);
                    setRootHint(false);
                }}
            >
                <h4>Folders{sort !== 'manual' && <span className="nv-sort-note"> · pages by {sort === 'edited' ? 'last edited' : 'name'}</span>}</h4>
                {rootFolders.map(f => folderRow(f, 0))}
                {rootPages.map(p => pageRow(p, 0, 'tree'))}
                {rootFolders.length === 0 && rootPages.length === 0 && <p className="nv-muted nv-tree-empty">No folders yet.</p>}
                {!readOnly && <div className="nv-root-drop">{drag ? 'Drop here to move to the top' : ''}</div>}
            </section>
        </div>
    );
}

function PageMenu({ p, readOnly, h, sort, setRenaming }: { p: PageMeta } & Props) {
    return (
        <Menu className="nv-row-more" title="Page options" label={<MoreHorizontal size={15} />} align="end" keepFocus={false}>
            {close => (
                <>
                    {!readOnly && <MenuItem icon={<Pencil size={14} />} onClick={() => { close(); setRenaming({ kind: 'page', id: p.id }); }}>Rename</MenuItem>}
                    {!readOnly && <MenuItem icon={<Pin size={14} />} onClick={() => { close(); h.togglePin(p); }}>{p.pinned ? 'Unpin' : 'Pin to the top'}</MenuItem>}
                    {!readOnly && <MenuItem icon={<Copy size={14} />} onClick={() => { close(); h.duplicate(p.id); }}>Duplicate</MenuItem>}
                    {!readOnly && <MenuItem icon={<MoveRight size={14} />} onClick={() => { close(); h.moveTo({ kind: 'page', id: p.id }); }}>Move to…</MenuItem>}
                    {!readOnly && sort === 'manual' && <MenuItem icon={<ArrowUp size={14} />} onClick={() => { close(); h.moveStep({ kind: 'page', id: p.id }, -1); }}>Move up</MenuItem>}
                    {!readOnly && sort === 'manual' && <MenuItem icon={<ArrowDown size={14} />} onClick={() => { close(); h.moveStep({ kind: 'page', id: p.id }, 1); }}>Move down</MenuItem>}
                    <MenuItem icon={<Printer size={14} />} onClick={() => { close(); h.exportPdf('page', p.id); }}>Export as PDF</MenuItem>
                    {!readOnly && <MenuDivider />}
                    {!readOnly && <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { close(); h.remove('page', p.id); }}>Move to bin</MenuItem>}
                </>
            )}
        </Menu>
    );
}

function FolderMenu({ f, level, readOnly, h, canAddPage, addPageReason, setRenaming }: { f: FolderRow; level: number } & Props) {
    const canNest = level < 4;
    return (
        <Menu className="nv-row-more" title="Folder options" label={<MoreHorizontal size={15} />} align="end" keepFocus={false}>
            {close => (
                <>
                    {!readOnly && <MenuItem icon={<Plus size={14} />} disabled={!canAddPage} hint={canAddPage ? undefined : 'limit'} onClick={() => { close(); h.newPage(f.id); }}>{canAddPage ? 'New page here' : addPageReason ?? 'New page here'}</MenuItem>}
                    {!readOnly && <MenuItem icon={<FolderPlus size={14} />} disabled={!canNest} onClick={() => { close(); h.newFolder(f.id); }}>{canNest ? 'New folder inside' : 'Folders go 4 levels deep at most'}</MenuItem>}
                    {!readOnly && <MenuItem icon={<Pencil size={14} />} onClick={() => { close(); setRenaming({ kind: 'folder', id: f.id }); }}>Rename</MenuItem>}
                    {!readOnly && <MenuItem icon={<MoveRight size={14} />} onClick={() => { close(); h.moveTo({ kind: 'folder', id: f.id }); }}>Move to…</MenuItem>}
                    {!readOnly && <MenuItem icon={<ArrowUp size={14} />} onClick={() => { close(); h.moveStep({ kind: 'folder', id: f.id }, -1); }}>Move up</MenuItem>}
                    {!readOnly && <MenuItem icon={<ArrowDown size={14} />} onClick={() => { close(); h.moveStep({ kind: 'folder', id: f.id }, 1); }}>Move down</MenuItem>}
                    <MenuItem icon={<Printer size={14} />} onClick={() => { close(); h.exportPdf('folder', f.id); }}>Export as PDF</MenuItem>
                    {!readOnly && <MenuDivider />}
                    {!readOnly && <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { close(); h.remove('folder', f.id); }}>Move to bin</MenuItem>}
                </>
            )}
        </Menu>
    );
}
