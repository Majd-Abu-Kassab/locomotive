import type { DocNode } from './doc';

// Unsaved text kept on the device, so it survives a dropped connection or a
// closed tab and is saved the next time the page opens online. Removed once
// the server has it, and all of a student's drafts go on sign-out.

export interface Draft {
    title: string;
    content: DocNode;
    /** The page revision this text was written on. */
    baseRevision: number;
    /** When it was typed (ms). */
    at: number;
}

const PREFIX = 'notive:draft:';
const key = (userId: string, pageId: string) => `${PREFIX}${userId}:${pageId}`;

export function saveDraft(userId: string, pageId: string, draft: Draft): boolean {
    try {
        localStorage.setItem(key(userId, pageId), JSON.stringify(draft));
        return true;
    } catch {
        // Storage full or blocked (private mode): the server copy still saves.
        return false;
    }
}

export function loadDraft(userId: string, pageId: string): Draft | null {
    try {
        const raw = localStorage.getItem(key(userId, pageId));
        if (!raw) return null;
        const d = JSON.parse(raw) as Draft;
        return d && d.content && typeof d.baseRevision === 'number' ? d : null;
    } catch {
        return null;
    }
}

/** Removes the draft, unless newer text was typed after `upTo` (ms). */
export function clearDraft(userId: string, pageId: string, upTo?: number) {
    try {
        if (upTo !== undefined) {
            const d = loadDraft(userId, pageId);
            if (d && d.at > upTo) return;
        }
        localStorage.removeItem(key(userId, pageId));
    } catch {
        /* nothing to do */
    }
}

/** Page ids with a draft waiting. */
export function draftPageIds(userId: string): string[] {
    const out: string[] = [];
    try {
        const p = `${PREFIX}${userId}:`;
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k?.startsWith(p)) out.push(k.slice(p.length));
        }
    } catch {
        /* nothing to do */
    }
    return out;
}

/** On sign-out: nobody else using this browser should find the notes. */
export function clearAllDrafts() {
    try {
        const keys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k?.startsWith(PREFIX)) keys.push(k);
        }
        keys.forEach(k => localStorage.removeItem(k));
    } catch {
        /* nothing to do */
    }
}
