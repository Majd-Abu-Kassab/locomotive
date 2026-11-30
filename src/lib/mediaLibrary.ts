import type { ContentType } from '@/lib/courseContent';

// Admin side of the file library (api/admin/media-library): files already
// uploaded, which any lesson can use without uploading them again.

const ROUTE = '/api/admin/media-library';

export interface LibraryUse {
    lessonId: string;
    lesson: string;
    module: string;
    courseId: string;
    course: string;
}

/** uploading: a new video no lesson uses yet, possibly still on its way to Bunny. */
export type LibraryFileState = 'ready' | 'processing' | 'uploading' | 'failed';

export interface LibraryFile {
    /** "storage:<path>" or "bunny:<video id>". */
    id: string;
    name: string;
    /** The course folder it was first uploaded to, or "Bunny Stream". */
    folder: string;
    kind: ContentType;
    /** Bytes. */
    size: number;
    /** Videos on Bunny: length in seconds. */
    seconds?: number;
    uploadedAt: string;
    state: LibraryFileState;
    usedIn: LibraryUse[];
}

async function send(init: RequestInit & { query?: string; body?: string }, fallback: string) {
    const res = await fetch(ROUTE + (init.query ?? ''), {
        ...init,
        cache: 'no-store',
        headers: init.body ? { 'content-type': 'application/json' } : undefined,
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : fallback);
    return body;
}

export async function listLibrary(): Promise<{ files: LibraryFile[]; bunnyError?: string }> {
    const body = await send({}, 'Couldn’t load the file library.');
    return { files: Array.isArray(body?.files) ? body.files : [], bunnyError: body?.bunnyError };
}

/** Makes the lesson show this library file (instead of whatever it showed before). */
export async function attachLibraryFile(lessonId: string, fileId: string): Promise<void> {
    await send({ method: 'POST', body: JSON.stringify({ lessonId, fileId }) }, 'Couldn’t attach the file.');
}

/** Deletes a file no lesson uses. */
export async function deleteLibraryFile(fileId: string): Promise<void> {
    await send({ method: 'DELETE', query: `?fileId=${encodeURIComponent(fileId)}` }, 'Couldn’t delete the file.');
}

export function formatBytes(bytes: number): string {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
}

export function formatDuration(seconds: number): string {
    const s = Math.round(seconds);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
