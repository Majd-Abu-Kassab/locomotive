import type { FolderRow, PageMeta, PageSort, Subject } from './api';

// The folder tree, worked out in the browser from the flat lists.

export const UNTITLED = 'Untitled';
export const pageTitle = (p: { title: string }) => p.title.trim() || UNTITLED;

export interface TreeIndex {
    folders: Map<string, FolderRow>;
    childFolders: Map<string | null, FolderRow[]>;
    childPages: Map<string | null, PageMeta[]>;
    /** Pages inside each folder, subfolders included. */
    pageCounts: Map<string, number>;
}

const byPosition = (a: { position: number; id: string }, b: { position: number; id: string }) =>
    a.position - b.position || (a.id < b.id ? -1 : 1);

export function sortPages(pages: PageMeta[], sort: PageSort): PageMeta[] {
    const out = [...pages];
    if (sort === 'edited') out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    else if (sort === 'name') out.sort((a, b) => pageTitle(a).localeCompare(pageTitle(b), undefined, { sensitivity: 'base', numeric: true }));
    else out.sort(byPosition);
    return out;
}

export function buildIndex(folders: FolderRow[], pages: PageMeta[], sort: PageSort): TreeIndex {
    const map = new Map(folders.map(f => [f.id, f]));
    const childFolders = new Map<string | null, FolderRow[]>();
    for (const f of folders) {
        // A folder whose parent isn't loaded shows at the top rather than vanishing.
        const parent = f.parent_id && map.has(f.parent_id) ? f.parent_id : null;
        const list = childFolders.get(parent) ?? [];
        list.push(f);
        childFolders.set(parent, list);
    }
    for (const list of childFolders.values()) list.sort(byPosition);

    const grouped = new Map<string | null, PageMeta[]>();
    for (const p of pages) {
        const parent = p.folder_id && map.has(p.folder_id) ? p.folder_id : null;
        const list = grouped.get(parent) ?? [];
        list.push(p);
        grouped.set(parent, list);
    }
    const childPages = new Map<string | null, PageMeta[]>();
    for (const [k, list] of grouped) childPages.set(k, sortPages(list, sort));

    const pageCounts = new Map<string, number>();
    const count = (id: string, seen: Set<string>): number => {
        if (pageCounts.has(id)) return pageCounts.get(id)!;
        if (seen.has(id)) return 0;
        seen.add(id);
        let n = childPages.get(id)?.length ?? 0;
        for (const c of childFolders.get(id) ?? []) n += count(c.id, seen);
        pageCounts.set(id, n);
        return n;
    };
    for (const f of folders) count(f.id, new Set());

    return { folders: map, childFolders, childPages, pageCounts };
}

/** 1 for a folder at the top. */
export function folderLevel(idx: TreeIndex, id: string | null): number {
    let n = 0;
    let cur = id;
    const seen = new Set<string>();
    while (cur && idx.folders.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        n++;
        cur = idx.folders.get(cur)!.parent_id;
    }
    return n;
}

/** Levels from this folder down: 1 = no subfolders. */
export function folderHeight(idx: TreeIndex, id: string): number {
    const kids = idx.childFolders.get(id) ?? [];
    return 1 + kids.reduce((m, k) => Math.max(m, folderHeight(idx, k.id)), 0);
}

/** This folder and every folder inside it. */
export function subtreeIds(idx: TreeIndex, id: string): string[] {
    const out = [id];
    for (const k of idx.childFolders.get(id) ?? []) out.push(...subtreeIds(idx, k.id));
    return out;
}

/** "Biology › Cells › Membranes" */
export function folderPath(idx: TreeIndex, id: string | null): string {
    const names: string[] = [];
    let cur = id;
    const seen = new Set<string>();
    while (cur && idx.folders.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        const f = idx.folders.get(cur)!;
        names.unshift(f.name);
        cur = f.parent_id;
    }
    return names.join(' › ');
}

/** The subject of the starter folder a folder sits in, if any. */
export function folderSubject(idx: TreeIndex, id: string | null): Subject | null {
    let cur = id;
    let top: FolderRow | null = null;
    const seen = new Set<string>();
    while (cur && idx.folders.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        top = idx.folders.get(cur)!;
        cur = top.parent_id;
    }
    return top?.subject ?? null;
}

/** Folders in tree order with their level, for "Move to…" pickers. */
export function flatFolders(idx: TreeIndex): { folder: FolderRow; level: number }[] {
    const out: { folder: FolderRow; level: number }[] = [];
    const walk = (parent: string | null, level: number) => {
        for (const f of idx.childFolders.get(parent) ?? []) {
            out.push({ folder: f, level });
            walk(f.id, level + 1);
        }
    };
    walk(null, 1);
    return out;
}
