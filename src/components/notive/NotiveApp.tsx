'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
    FilePlus, FolderPlus, Search, Trash2, PanelLeftOpen, PanelLeftClose, Loader2, Lock, MoreHorizontal, Pin, Copy,
    History, Printer, MoveRight, ArrowDownWideNarrow, NotebookPen, X,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useSupabase } from '@/contexts/SupabaseContext';
import {
    FolderRow, NotiveStatus, PageFull, PageMeta, PageSort, asNotiveError, createFolder, createPage, duplicatePage,
    getPage, getTree, openNotebook, renameFolder, renamePage, reorder, restoreBatch, savePage, setPinned, setPrefs,
    setWelcomed, touchRecent, trash, logLimit,
} from '@/lib/notive/api';
import { cleanDoc } from '@/lib/notive/doc';
import { clearDraft, draftPageIds, loadDraft } from '@/lib/notive/drafts';
import { buildIndex, folderHeight, folderLevel, folderPath, pageTitle, subtreeIds } from '@/lib/notive/tree';
import NotebookTree, { DragItem, DropWhere, TreeHandlers } from './NotebookTree';
import PageEditor, { PageEditorHandle } from './PageEditor';
import { BinPanel, ConfirmDialog, HistoryPanel, MoveDialog, SearchPanel, Welcome } from './Panels';
import { Menu, MenuItem, MenuDivider } from './Menu';
import './notive.css';

type Panel = 'search' | 'bin' | 'history' | null;

const SORT_LABEL: Record<PageSort, string> = { manual: 'My order', edited: 'Last edited', name: 'Name' };

export default function NotiveApp() {
    const { user } = useAuth();
    const supabase = useSupabase();
    const router = useRouter();
    const params = useSearchParams();
    const pageParam = params.get('page');

    const [status, setStatus] = useState<NotiveStatus | null>(null);
    const [folders, setFolders] = useState<FolderRow[]>([]);
    const [pages, setPages] = useState<PageMeta[]>([]);
    const [loadError, setLoadError] = useState('');
    const [open, setOpen] = useState<PageFull | null>(null);
    const [pageMissing, setPageMissing] = useState(false);
    const [pageLoading, setPageLoading] = useState(false);
    const [panel, setPanel] = useState<Panel>(null);
    const [treeOpen, setTreeOpen] = useState(false);
    const [renaming, setRenaming] = useState<{ kind: 'folder' | 'page'; id: string } | null>(null);
    const [moving, setMoving] = useState<DragItem | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<{ kind: 'folder' | 'page'; id: string; name: string; pages: number; folders: number } | null>(null);
    const [toast, setToast] = useState<{ text: string; batch?: string } | null>(null);
    const [recentIds, setRecentIds] = useState<string[]>([]);
    const [sort, setSort] = useState<PageSort>('manual');
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [showWelcome, setShowWelcome] = useState(false);
    const [drafts, setDrafts] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);

    const editorHandle = useRef<PageEditorHandle | null>(null);
    const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const prefsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const loggedPageLimit = useRef(false);

    const ready = status !== null;
    const readOnly = status?.access === 'lapsed';
    const free = status?.access === 'free';

    const showToast = useCallback((text: string, batch?: string) => {
        setToast({ text, batch });
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), batch ? 9000 : 6000);
    }, []);

    const fail = useCallback((err: unknown) => {
        showToast(asNotiveError(err).message);
    }, [showToast]);

    // ===== Loading =====
    const refreshTree = useCallback(async () => {
        if (!user) return;
        const t = await getTree(supabase, user.id);
        setFolders(t.folders);
        setPages(t.pages);
    }, [supabase, user]);

    const refreshStatus = useCallback(async () => {
        const s = await openNotebook(supabase);
        setStatus(s);
        return s;
    }, [supabase]);

    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        (async () => {
            try {
                const s = await openNotebook(supabase);
                if (cancelled) return;
                setStatus(s);
                setRecentIds(s.recent);
                setSort(s.prefs.sort ?? 'manual');
                setCollapsed(new Set(s.prefs.collapsed ?? []));
                setShowWelcome(!s.welcomed);
                const t = await getTree(supabase, user.id);
                if (cancelled) return;
                setFolders(t.folders);
                setPages(t.pages);

                // Unsaved text left on this device for other pages: save it now.
                const waiting = draftPageIds(user.id);
                setDrafts(new Set(waiting));
                if (s.access !== 'lapsed') {
                    for (const id of waiting) {
                        if (id === new URLSearchParams(window.location.search).get('page')) continue;
                        const d = loadDraft(user.id, id);
                        if (!d) continue;
                        try {
                            const r = await savePage(supabase, id, d.title, cleanDoc(d.content), d.baseRevision);
                            clearDraft(user.id, id, d.at);
                            setPages(list => list.map(p => (p.id === id ? { ...p, title: r.title, updated_at: r.updated_at, char_count: r.char_count, revision: r.revision } : p)));
                            setDrafts(set => { const n = new Set(set); n.delete(id); return n; });
                        } catch (e) {
                            const code = asNotiveError(e).code;
                            // The page was deleted meanwhile: nothing to save it into.
                            if (code === 'not_found') {
                                clearDraft(user.id, id);
                                setDrafts(set => { const n = new Set(set); n.delete(id); return n; });
                            }
                        }
                    }
                }
            } catch (e) {
                if (!cancelled) setLoadError(asNotiveError(e).message);
            }
        })();
        return () => { cancelled = true; };
    }, [supabase, user]);

    // Opening the page named in the address.
    useEffect(() => {
        if (!user || !ready) return;
        if (!pageParam) {
            setOpen(null);
            setPageMissing(false);
            return;
        }
        if (open?.id === pageParam) return;
        let cancelled = false;
        setPageLoading(true);
        setPageMissing(false);
        getPage(supabase, pageParam)
            .then(p => {
                if (cancelled) return;
                setOpen(p);
                setPageMissing(!p);
                if (p) {
                    setRecentIds(ids => [p.id, ...ids.filter(x => x !== p.id)].slice(0, 10));
                    touchRecent(supabase, p.id).catch(() => {});
                    setDrafts(set => { if (!set.has(p.id)) return set; const n = new Set(set); n.delete(p.id); return n; });
                }
            })
            .catch(e => { if (!cancelled) fail(e); })
            .finally(() => { if (!cancelled) setPageLoading(false); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pageParam, user, ready, supabase]);

    // The last page opened, when the address names none.
    const openedDefault = useRef(false);
    useEffect(() => {
        if (openedDefault.current || !status || pageParam || showWelcome || !pages.length) return;
        openedDefault.current = true;
        const last = recentIds.find(id => pages.some(p => p.id === id));
        if (last) router.replace(`/notive?page=${last}`, { scroll: false });
    }, [status, pageParam, showWelcome, pages, recentIds, router]);

    // ===== Derived =====
    const index = useMemo(() => buildIndex(folders, pages, sort), [folders, pages, sort]);
    const pagesById = useMemo(() => new Map(pages.map(p => [p.id, p])), [pages]);
    const pinned = useMemo(() => pages.filter(p => p.pinned).sort((a, b) => pageTitle(a).localeCompare(pageTitle(b))), [pages]);
    const recent = useMemo(() => recentIds.map(id => pagesById.get(id)).filter((p): p is PageMeta => !!p).slice(0, 10), [recentIds, pagesById]);
    const folderLevels = useMemo(() => new Map(folders.map(f => [f.id, folderLevel(index, f.id)])), [folders, index]);
    const paths = useMemo(() => new Map(pages.map(p => [p.id, folderPath(index, p.folder_id)])), [pages, index]);

    const pageCap = status?.limits.pages ?? 30;
    const canAddPage = !!status && !readOnly && status.pageCount < pageCap;
    const addPageReason = !status ? '' : readOnly
        ? 'Your notebook is read-only.'
        : status.pageCount >= pageCap
            ? free
                ? `Free accounts have ${pageCap} pages, counting the bin. Empty the bin or upgrade for more.`
                : 'You’ve reached the most pages a notebook can have.'
            : '';

    // ===== Navigation =====
    const goTo = useCallback((id: string | null) => {
        setPanel(p => (p === 'history' ? null : p));
        setTreeOpen(false);
        router.push(id ? `/notive?page=${id}` : '/notive', { scroll: false });
    }, [router]);

    const savePrefsSoon = useCallback((next: { sort?: PageSort; collapsed?: string[] }) => {
        if (prefsTimer.current) clearTimeout(prefsTimer.current);
        prefsTimer.current = setTimeout(() => {
            setPrefs(supabase, next).catch(() => {});
        }, 800);
    }, [supabase]);

    const prefsNow = useRef<{ sort: PageSort; collapsed: string[] }>({ sort: 'manual', collapsed: [] });
    prefsNow.current = { sort, collapsed: Array.from(collapsed) };

    // ===== Actions =====
    const newPage = useCallback(async (folderId: string | null) => {
        if (!status) return;
        if (!canAddPage) {
            showToast(addPageReason);
            if (free && !loggedPageLimit.current) {
                loggedPageLimit.current = true;
                logLimit(supabase, 'page_limit').catch(() => {});
            }
            return;
        }
        setBusy(true);
        try {
            await editorHandle.current?.flush();
            const p = await createPage(supabase, folderId);
            setPages(list => [...list, p]);
            setStatus(s => (s ? { ...s, pageCount: s.pageCount + 1 } : s));
            if (folderId) setCollapsed(c => { if (!c.has(folderId)) return c; const n = new Set(c); n.delete(folderId); return n; });
            setShowWelcome(false);
            goTo(p.id);
            // Typing goes straight into the title.
            setTimeout(() => (document.querySelector('.nv-title') as HTMLTextAreaElement | null)?.focus(), 350);
        } catch (e) {
            const err = asNotiveError(e);
            if (err.code === 'page_limit') {
                refreshStatus().catch(() => {});
                showToast(free ? `Free accounts have ${pageCap} pages, counting the bin. Empty the bin or upgrade for more.` : err.message);
            } else fail(e);
        } finally {
            setBusy(false);
        }
    }, [status, canAddPage, addPageReason, free, supabase, showToast, goTo, refreshStatus, fail, pageCap]);

    const newFolder = useCallback(async (parentId: string | null) => {
        if (readOnly) return;
        if (parentId && (folderLevels.get(parentId) ?? 1) >= (status?.limits.depth ?? 4)) {
            showToast('Folders can only go 4 levels deep.');
            return;
        }
        try {
            const f = await createFolder(supabase, parentId, 'New folder');
            setFolders(list => [...list, f]);
            if (parentId) setCollapsed(c => { if (!c.has(parentId)) return c; const n = new Set(c); n.delete(parentId); return n; });
            setRenaming({ kind: 'folder', id: f.id });
        } catch (e) {
            fail(e);
        }
    }, [readOnly, folderLevels, status, supabase, showToast, fail]);

    const rename = useCallback(async (kind: 'folder' | 'page', id: string, name: string) => {
        try {
            if (kind === 'folder') {
                if (!name.trim()) return;
                const f = await renameFolder(supabase, id, name);
                setFolders(list => list.map(x => (x.id === id ? { ...x, name: f.name } : x)));
            } else {
                await editorHandle.current?.flush();
                const r = await renamePage(supabase, id, name);
                setPages(list => list.map(p => (p.id === id ? { ...p, title: r.title, revision: r.revision, updated_at: r.updated_at, char_count: r.char_count } : p)));
                if (open?.id === id) editorHandle.current?.applyRename(r.title, r.revision);
            }
        } catch (e) {
            const err = asNotiveError(e);
            showToast(err.code === 'too_long' ? 'That title doesn’t fit: free pages hold 300 characters, title included.' : err.message);
        }
    }, [supabase, open?.id, showToast]);

    const duplicate = useCallback(async (id: string) => {
        if (!canAddPage) {
            showToast(addPageReason);
            return;
        }
        try {
            if (open?.id === id) await editorHandle.current?.flush();
            const p = await duplicatePage(supabase, id);
            setPages(list => [...list, p]);
            setStatus(s => (s ? { ...s, pageCount: s.pageCount + 1 } : s));
            goTo(p.id);
            showToast('Copied.');
        } catch (e) {
            fail(e);
        }
    }, [canAddPage, addPageReason, open?.id, supabase, goTo, showToast, fail]);

    const togglePin = useCallback(async (p: PageMeta) => {
        try {
            await setPinned(supabase, p.id, !p.pinned);
            setPages(list => list.map(x => (x.id === p.id ? { ...x, pinned: !p.pinned } : x)));
        } catch (e) {
            fail(e);
        }
    }, [supabase, fail]);

    /** Why a folder can't go into `target`, or null if it can. */
    const placeProblem = useCallback((item: DragItem, target: string | null): string | null => {
        if (item.kind === 'page') return null;
        if (target && subtreeIds(index, item.id).includes(target)) return 'Can’t go inside itself';
        const depth = status?.limits.depth ?? 4;
        if ((target ? folderLevel(index, target) : 0) + folderHeight(index, item.id) > depth) return 'Too deep (4 levels at most)';
        return null;
    }, [index, status]);

    /** Puts an item into a parent at a place in the order. */
    const place = useCallback(async (item: DragItem, parent: string | null, beforeId: string | null, afterId: string | null) => {
        const siblings = item.kind === 'folder'
            ? (index.childFolders.get(parent) ?? []).map(f => f.id)
            : (index.childPages.get(parent) ?? []).slice().sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1)).map(p => p.id);
        const ids = siblings.filter(x => x !== item.id);
        let at = ids.length;
        if (beforeId) at = Math.max(0, ids.indexOf(beforeId));
        else if (afterId) at = ids.indexOf(afterId) + 1 || ids.length;
        ids.splice(at, 0, item.id);
        // Shown at once; put back if the server says no.
        const before = { folders, pages };
        if (item.kind === 'folder') {
            setFolders(list => list.map(f => {
                const i = ids.indexOf(f.id);
                return i === -1 ? f : { ...f, parent_id: parent, position: i + 1 };
            }));
        } else {
            setPages(list => list.map(p => {
                const i = ids.indexOf(p.id);
                return i === -1 ? p : { ...p, folder_id: parent, position: i + 1 };
            }));
        }
        try {
            await reorder(supabase, item.kind, parent, ids);
        } catch (e) {
            setFolders(before.folders);
            setPages(before.pages);
            fail(e);
        }
    }, [index, folders, pages, supabase, fail]);

    const canDrop = useCallback((item: DragItem, targetKind: 'folder' | 'page', targetId: string, where: DropWhere): boolean => {
        if (item.id === targetId) return false;
        if (item.kind === 'folder') {
            if (targetKind === 'page') return false;
            const parent = where === 'inside' ? targetId : index.folders.get(targetId)?.parent_id ?? null;
            return placeProblem(item, parent) === null;
        }
        return true;
    }, [index, placeProblem]);

    const drop = useCallback((item: DragItem, targetKind: 'folder' | 'page' | 'root', targetId: string | null, where: DropWhere) => {
        if (targetKind === 'root') {
            if (placeProblem(item, null)) return;
            void place(item, null, null, null);
            return;
        }
        if (targetKind === 'folder' && targetId) {
            const f = index.folders.get(targetId);
            if (!f) return;
            if (where === 'inside') {
                setCollapsed(c => { if (!c.has(targetId)) return c; const n = new Set(c); n.delete(targetId); return n; });
                void place(item, targetId, null, null);
            } else if (item.kind === 'folder') {
                void place(item, f.parent_id, where === 'before' ? targetId : null, where === 'after' ? targetId : null);
            } else {
                // A page dropped beside a folder goes into that folder's parent.
                void place(item, f.parent_id, null, null);
            }
            return;
        }
        if (targetKind === 'page' && targetId) {
            const p = pagesById.get(targetId);
            if (!p) return;
            const parent = p.folder_id && index.folders.has(p.folder_id) ? p.folder_id : null;
            if (sort !== 'manual') {
                void place(item, parent, null, null);
                return;
            }
            void place(item, parent, where === 'before' ? targetId : null, where === 'after' ? targetId : null);
        }
    }, [index, pagesById, sort, place, placeProblem]);

    const moveStep = useCallback((item: DragItem, dir: -1 | 1) => {
        if (item.kind === 'folder') {
            const f = index.folders.get(item.id);
            if (!f) return;
            const list = index.childFolders.get(f.parent_id && index.folders.has(f.parent_id) ? f.parent_id : null) ?? [];
            const i = list.findIndex(x => x.id === item.id);
            const j = i + dir;
            if (i === -1 || j < 0 || j >= list.length) return;
            void place(item, f.parent_id, dir === -1 ? list[j].id : null, dir === 1 ? list[j].id : null);
        } else {
            const p = pagesById.get(item.id);
            if (!p) return;
            const parent = p.folder_id && index.folders.has(p.folder_id) ? p.folder_id : null;
            const list = (index.childPages.get(parent) ?? []).slice().sort((a, b) => a.position - b.position);
            const i = list.findIndex(x => x.id === item.id);
            const j = i + dir;
            if (i === -1 || j < 0 || j >= list.length) return;
            void place(item, parent, dir === -1 ? list[j].id : null, dir === 1 ? list[j].id : null);
        }
    }, [index, pagesById, place]);

    const askRemove = useCallback((kind: 'folder' | 'page', id: string) => {
        if (kind === 'page') {
            const p = pagesById.get(id);
            setConfirmDelete({ kind, id, name: p ? pageTitle(p) : 'Untitled', pages: 1, folders: 0 });
        } else {
            const f = index.folders.get(id);
            setConfirmDelete({ kind, id, name: f?.name ?? 'Folder', pages: index.pageCounts.get(id) ?? 0, folders: subtreeIds(index, id).length - 1 });
        }
    }, [pagesById, index]);

    const remove = useCallback(async () => {
        if (!confirmDelete) return;
        const { kind, id } = confirmDelete;
        setBusy(true);
        try {
            if (open && (kind === 'page' ? open.id === id : subtreeIds(index, id).includes(open.folder_id ?? ''))) {
                await editorHandle.current?.flush();
            }
            const r = await trash(supabase, kind, id);
            const goneFolders = kind === 'folder' ? new Set(subtreeIds(index, id)) : new Set<string>();
            setFolders(list => list.filter(f => !goneFolders.has(f.id)));
            setPages(list => list.filter(p => (kind === 'page' ? p.id !== id : !goneFolders.has(p.folder_id ?? ''))));
            if (open && (kind === 'page' ? open.id === id : goneFolders.has(open.folder_id ?? ''))) goTo(null);
            setConfirmDelete(null);
            showToast(
                kind === 'page' ? 'Page moved to the bin.' : `Folder moved to the bin${r.pages ? ` with ${r.pages} page${r.pages === 1 ? '' : 's'}` : ''}.`,
                r.batch,
            );
        } catch (e) {
            fail(e);
        } finally {
            setBusy(false);
        }
    }, [confirmDelete, open, index, supabase, goTo, showToast, fail]);

    const undoDelete = useCallback(async (batch: string) => {
        setToast(null);
        try {
            await restoreBatch(supabase, batch);
            await refreshTree();
            showToast('Restored.');
        } catch (e) {
            fail(e);
        }
    }, [supabase, refreshTree, showToast, fail]);

    const exportPdf = useCallback(async (kind: 'folder' | 'page' | 'all', id?: string) => {
        if (open) await editorHandle.current?.flush();
        const url = kind === 'all' ? '/notive/print?all=1' : `/notive/print?${kind}=${id}`;
        window.open(url, '_blank', 'noopener');
    }, [open]);

    const toggleFolder = useCallback((id: string) => {
        setCollapsed(c => {
            const n = new Set(c);
            if (n.has(id)) n.delete(id); else n.add(id);
            savePrefsSoon({ ...prefsNow.current, collapsed: Array.from(n) });
            return n;
        });
    }, [savePrefsSoon]);

    const changeSort = (s: PageSort) => {
        setSort(s);
        savePrefsSoon({ ...prefsNow.current, sort: s });
    };

    const dismissWelcome = (start: boolean) => {
        setShowWelcome(false);
        setWelcomed(supabase).catch(() => {});
        if (start) {
            const general = folders.find(f => f.subject === 'general_knowledge' && !f.parent_id) ?? null;
            void newPage(general?.id ?? null);
        }
    };

    const handlers: TreeHandlers = {
        openPage: id => goTo(id),
        newPage: id => void newPage(id),
        newFolder: id => void newFolder(id),
        rename: (k, id, name) => void rename(k, id, name),
        duplicate: id => void duplicate(id),
        togglePin: p => void togglePin(p),
        moveTo: item => setMoving(item),
        moveStep,
        drop,
        canDrop,
        remove: askRemove,
        exportPdf: (k, id) => void exportPdf(k, id),
        toggleFolder,
    };

    const onSaved = useCallback((id: string, patch: Partial<PageMeta>) => {
        setPages(list => list.map(p => (p.id === id ? { ...p, ...patch } : p)));
        setOpen(o => (o && o.id === id ? { ...o, ...patch } : o));
    }, []);

    const onReadOnly = useCallback(() => {
        refreshStatus().catch(() => {});
    }, [refreshStatus]);

    const onGone = useCallback((reason: 'deleted' | 'missing') => {
        showToast(reason === 'deleted' ? 'This page was moved to the bin on another device.' : 'This page isn’t there any more.');
        refreshTree().catch(() => {});
        goTo(null);
    }, [showToast, refreshTree, goTo]);

    // Ctrl/Cmd+Shift+F: search the notebook.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
                e.preventDefault();
                setPanel('search');
            }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, []);

    // ===== Render =====
    if (loadError) {
        return (
            <div className="nv-state">
                <p>{loadError}</p>
                <button type="button" className="btn btn-secondary" onClick={() => window.location.reload()}>Try again</button>
            </div>
        );
    }
    if (!status) {
        return <div className="nv-state"><Loader2 size={28} className="nv-spin" /></div>;
    }

    const openMeta = open ? pagesById.get(open.id) : undefined;
    const openFolderPath = open ? folderPath(index, open.folder_id) : '';

    const pageActions = open && (
        <Menu className="nv-tb-btn" title="Page options" label={<MoreHorizontal size={17} />} align="end" keepFocus={false}>
            {close => (
                <>
                    {!readOnly && openMeta && <MenuItem icon={<Pin size={14} />} onClick={() => { close(); void togglePin(openMeta); }}>{openMeta.pinned ? 'Unpin' : 'Pin to the top'}</MenuItem>}
                    {!readOnly && <MenuItem icon={<Copy size={14} />} disabled={!canAddPage} onClick={() => { close(); void duplicate(open.id); }}>Duplicate</MenuItem>}
                    {!readOnly && <MenuItem icon={<MoveRight size={14} />} onClick={() => { close(); setMoving({ kind: 'page', id: open.id }); }}>Move to…</MenuItem>}
                    <MenuItem icon={<History size={14} />} onClick={() => { close(); setPanel('history'); }}>Page history</MenuItem>
                    <MenuItem icon={<Printer size={14} />} onClick={() => { close(); void exportPdf('page', open.id); }}>Export as PDF</MenuItem>
                    {!readOnly && <MenuDivider />}
                    {!readOnly && <MenuItem danger icon={<Trash2 size={14} />} onClick={() => { close(); askRemove('page', open.id); }}>Move to bin</MenuItem>}
                </>
            )}
        </Menu>
    );

    const moveName = moving ? (moving.kind === 'page' ? pageTitle(pagesById.get(moving.id) ?? { title: '' }) : index.folders.get(moving.id)?.name ?? '') : '';

    return (
        <div className={`nv-app${treeOpen ? ' tree-open' : ''}`}>
            <div className="nv-tree-pane" aria-label="Notebook pages">
                <div className="nv-tree-head">
                    <h2><NotebookPen size={18} /> Notive</h2>
                    <button type="button" className="btn btn-ghost btn-icon nv-tree-close" onClick={() => setTreeOpen(false)} aria-label="Close the page list"><PanelLeftClose size={18} /></button>
                </div>
                <div className="nv-tree-actions">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void newPage(null)} disabled={!canAddPage || busy} title={canAddPage ? 'New page' : addPageReason}>
                        <FilePlus size={15} /> New page
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void newFolder(null)} disabled={readOnly} title="New folder" aria-label="New folder"><FolderPlus size={15} /></button>
                    <button type="button" className={`btn btn-sm ${panel === 'search' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => { setPanel(p => (p === 'search' ? null : 'search')); setTreeOpen(false); }} title="Search notes (Ctrl+Shift+F)" aria-label="Search notes"><Search size={15} /></button>
                    <Menu className="btn btn-secondary btn-sm" title={`Sort pages: ${SORT_LABEL[sort]}`} label={<ArrowDownWideNarrow size={15} />} align="end" keepFocus={false}>
                        {close => (Object.keys(SORT_LABEL) as PageSort[]).map(k => (
                            <MenuItem key={k} active={k === sort} onClick={() => { changeSort(k); close(); }}>{SORT_LABEL[k]}</MenuItem>
                        ))}
                    </Menu>
                </div>
                {!canAddPage && !readOnly && <p className="nv-cap-note">{addPageReason}</p>}

                <NotebookTree
                    index={index}
                    pinned={pinned}
                    recent={recent}
                    selectedId={open?.id ?? pageParam}
                    collapsed={collapsed}
                    sort={sort}
                    readOnly={readOnly}
                    canAddPage={canAddPage}
                    addPageReason={addPageReason}
                    folderLevels={folderLevels}
                    drafts={drafts}
                    renaming={renaming}
                    setRenaming={setRenaming}
                    h={handlers}
                />

                <div className="nv-tree-foot">
                    <button type="button" className={`nv-foot-btn${panel === 'bin' ? ' on' : ''}`} onClick={() => { setPanel(p => (p === 'bin' ? null : 'bin')); setTreeOpen(false); }}>
                        <Trash2 size={15} /> Bin
                    </button>
                    <button type="button" className="nv-foot-btn" onClick={() => void exportPdf('all')}><Printer size={15} /> Export all</button>
                    {free && (
                        <span className="nv-usage" title="Pages in the bin count too">
                            {status.pageCount} of {pageCap} pages · <Link href="/upgrade#plans">Upgrade</Link>
                        </span>
                    )}
                </div>
            </div>
            {treeOpen && <div className="nv-scrim" onClick={() => setTreeOpen(false)} aria-hidden="true" />}

            <main className="nv-main">
                <div className="nv-mobile-bar">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTreeOpen(true)} aria-label="Show the page list"><PanelLeftOpen size={16} /> Pages</button>
                    <span className="nv-mobile-title">{open ? pageTitle(openMeta ?? open) : 'Notive'}</span>
                    <button type="button" className="btn btn-ghost btn-icon" onClick={() => setPanel(p => (p === 'search' ? null : 'search'))} aria-label="Search notes"><Search size={17} /></button>
                </div>

                {readOnly && (
                    <div className="nv-banner">
                        <Lock size={16} />
                        <span>Your paid Notive has ended, so your notebook is read-only. You can still read, search and export it. <Link href="/upgrade#plans">Renew</Link> to write again.</span>
                    </div>
                )}

                <div className="nv-main-body">
                    {showWelcome && !pageParam ? (
                        <Welcome status={status} onStart={() => dismissWelcome(true)} onDismiss={() => dismissWelcome(false)} />
                    ) : pageLoading && !open ? (
                        <div className="nv-state"><Loader2 size={24} className="nv-spin" /></div>
                    ) : open && user ? (
                        <PageEditor
                            key={open.id}
                            userId={user.id}
                            page={open}
                            status={status}
                            pages={pages}
                            paths={paths}
                            folderPath={openFolderPath}
                            handleRef={editorHandle}
                            onSaved={onSaved}
                            onOpenPage={goTo}
                            onReadOnly={onReadOnly}
                            onGone={onGone}
                            headerActions={pageActions}
                        />
                    ) : pageMissing ? (
                        <div className="nv-state">
                            <p>This page isn’t in your notebook. It may have been deleted.</p>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => goTo(null)}>Back to the notebook</button>
                        </div>
                    ) : (
                        <div className="nv-state nv-blank">
                            <NotebookPen size={34} />
                            <p>Pick a page on the left, or start a new one.</p>
                            {!readOnly && (
                                <button type="button" className="btn btn-primary btn-sm" onClick={() => void newPage(null)} disabled={!canAddPage} title={canAddPage ? undefined : addPageReason}>
                                    <FilePlus size={15} /> New page
                                </button>
                            )}
                            {!canAddPage && !readOnly && <p className="nv-muted">{addPageReason}</p>}
                        </div>
                    )}
                </div>
            </main>

            {panel === 'search' && <SearchPanel index={index} onOpen={id => goTo(id)} onClose={() => setPanel(null)} />}
            {panel === 'bin' && (
                <BinPanel
                    onClose={() => setPanel(null)}
                    onChanged={() => {
                        refreshTree().catch(() => {});
                        refreshStatus().catch(() => {});
                    }}
                />
            )}
            {panel === 'history' && open && (
                <HistoryPanel
                    pageId={open.id}
                    readOnly={readOnly}
                    onClose={() => setPanel(null)}
                    beforeRestore={async () => { await editorHandle.current?.flush(); }}
                    onRestored={() => {
                        void editorHandle.current?.reload();
                        showToast('Version restored.');
                    }}
                />
            )}

            {moving && (
                <MoveDialog
                    index={index}
                    item={moving}
                    name={moveName}
                    canPlace={target => placeProblem(moving, target)}
                    onClose={() => setMoving(null)}
                    onMove={target => {
                        const item = moving;
                        setMoving(null);
                        if (target) setCollapsed(c => { if (!c.has(target)) return c; const n = new Set(c); n.delete(target); return n; });
                        void place(item, target, null, null);
                        if (open && item.kind === 'page' && item.id === open.id) setOpen(o => (o ? { ...o, folder_id: target } : o));
                    }}
                />
            )}

            {confirmDelete && (
                <ConfirmDialog
                    title={confirmDelete.kind === 'page' ? 'Move this page to the bin?' : 'Move this folder to the bin?'}
                    body={confirmDelete.kind === 'page' ? (
                        <p>“{confirmDelete.name}” goes to the bin. You can restore it for 30 days.</p>
                    ) : (
                        <p>
                            “{confirmDelete.name}”{confirmDelete.folders > 0 ? `, the ${confirmDelete.folders} folder${confirmDelete.folders === 1 ? '' : 's'} inside it,` : ''} and{' '}
                            <strong>{confirmDelete.pages} page{confirmDelete.pages === 1 ? '' : 's'}</strong> go to the bin together. You can restore them together for 30 days.
                        </p>
                    )}
                    confirm="Move to bin"
                    danger
                    busy={busy}
                    onConfirm={() => void remove()}
                    onCancel={() => setConfirmDelete(null)}
                />
            )}

            {toast && (
                <div className="nv-toast" role="status">
                    <span>{toast.text}</span>
                    {toast.batch && <button type="button" className="nv-toast-undo" onClick={() => void undoDelete(toast.batch!)}>Undo</button>}
                    <button type="button" className="nv-toast-x" onClick={() => setToast(null)} aria-label="Dismiss"><X size={14} /></button>
                </div>
            )}
        </div>
    );
}

