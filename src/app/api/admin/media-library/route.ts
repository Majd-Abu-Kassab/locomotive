import { NextRequest, NextResponse } from 'next/server';
import { SupabaseClient } from '@supabase/supabase-js';
import { adminClient } from '@/lib/adminServer';
import {
    BUNNY_PREFIX, BunnyVideo, bunnyConfig, bunnyDeleteVideo, bunnyGetVideo, bunnyListVideos, bunnyUploadedAt,
    bunnyVideoId, isBunnyVideoId,
} from '@/lib/bunny';
import {
    COURSE_CONTENT_BUCKET, ContentType, contentTypeFor, lessonFileMismatch, storageFileName, storagePath,
} from '@/lib/courseContent';
import type { LibraryFile, LibraryFileState, LibraryUse } from '@/lib/mediaLibrary';

// The file library: every lesson file already uploaded (PDFs, slides and
// older videos in Storage, videos on Bunny Stream), so one upload can be used
// by any number of lessons, in any course. Admins only.
//   GET                          → { files, bunnyError? }
//   POST   { lessonId, fileId }  → the lesson now shows that file
//   DELETE ?fileId=…             → deletes a file no lesson uses
// A file id is "storage:<path in the bucket>" or "bunny:<video id>".
// Files stay here when their lesson is deleted or gets a different file;
// only deleting them here removes them.
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };
const STORAGE_PREFIX = 'storage:';
// A Bunny upload pass lasts 12 hours (api/admin/bunny-upload); a video that
// no lesson uses yet and isn't ready may still be uploading until then.
const UPLOAD_WINDOW_MS = 12 * 60 * 60 * 1000;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/** The library id of the file a lesson's content_url points at, or null for an outside link. */
function fileIdOf(contentUrl: string | null): string | null {
    const video = bunnyVideoId(contentUrl);
    if (video) return BUNNY_PREFIX + video;
    const path = storagePath(contentUrl);
    return path ? STORAGE_PREFIX + path : null;
}

/** Which lessons use each file, by file id. */
async function lessonUses(admin: SupabaseClient): Promise<Map<string, LibraryUse[]>> {
    const [lessons, modules, courses] = await Promise.all([
        admin.from('topics').select('id, name, module_id, content_url').not('content_url', 'is', null),
        admin.from('modules').select('id, name, course_id'),
        admin.from('courses').select('id, name'),
    ]);
    const error = lessons.error || modules.error || courses.error;
    if (error) throw new Error(error.message);
    const moduleById = new Map((modules.data ?? []).map(m => [m.id, m]));
    const courseById = new Map((courses.data ?? []).map(c => [c.id, c]));
    const uses = new Map<string, LibraryUse[]>();
    for (const lesson of lessons.data ?? []) {
        const fileId = fileIdOf(lesson.content_url);
        if (!fileId) continue;
        const mod = moduleById.get(lesson.module_id);
        const course = mod ? courseById.get(mod.course_id) : undefined;
        const list = uses.get(fileId) ?? [];
        list.push({
            lessonId: lesson.id,
            lesson: lesson.name,
            module: mod?.name ?? '',
            courseId: course?.id ?? '',
            course: course?.name ?? '',
        });
        uses.set(fileId, list);
    }
    return uses;
}

interface StoredFile { path: string; size: number; uploadedAt: string; }

/** Every file in the bucket (lesson uploads sit in one folder per course). */
async function storedFiles(admin: SupabaseClient, prefix = ''): Promise<StoredFile[]> {
    const PAGE = 1000;
    const files: StoredFile[] = [];
    for (let offset = 0; ; offset += PAGE) {
        const { data, error } = await admin.storage.from(COURSE_CONTENT_BUCKET)
            .list(prefix, { limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } });
        if (error) throw new Error(error.message);
        for (const entry of data ?? []) {
            const path = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.id === null) files.push(...await storedFiles(admin, path)); // a folder
            else if (entry.name !== '.emptyFolderPlaceholder') {
                files.push({
                    path,
                    size: Number(entry.metadata?.size) || 0,
                    uploadedAt: entry.created_at ?? entry.updated_at ?? '',
                });
            }
        }
        if ((data?.length ?? 0) < PAGE) return files;
    }
}

function videoState(v: BunnyVideo, used: boolean): LibraryFileState {
    if (v.status === 4) return 'ready';
    if (v.status === 5 || v.status === 6) return 'failed';
    const recent = Date.now() - bunnyUploadedAt(v).getTime() < UPLOAD_WINDOW_MS;
    if (!used && recent) return 'uploading';
    if (!used && v.status === 0) return 'failed'; // the upload never finished
    return 'processing';
}

export async function GET() {
    const admin = await adminClient();
    if (!admin) return fail('Admins only', 403);
    try {
        const cfg = bunnyConfig();
        const [uses, stored, videos] = await Promise.all([
            lessonUses(admin),
            storedFiles(admin),
            cfg ? bunnyListVideos(cfg).catch((err: Error) => err) : Promise.resolve([] as BunnyVideo[]),
        ]);

        const files: LibraryFile[] = stored.map(f => ({
            id: STORAGE_PREFIX + f.path,
            name: storageFileName(f.path),
            folder: f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '',
            kind: contentTypeFor(f.path),
            size: f.size,
            uploadedAt: f.uploadedAt,
            state: 'ready',
            usedIn: uses.get(STORAGE_PREFIX + f.path) ?? [],
        }));
        if (Array.isArray(videos)) {
            for (const v of videos) {
                const usedIn = uses.get(BUNNY_PREFIX + v.guid) ?? [];
                files.push({
                    id: BUNNY_PREFIX + v.guid,
                    name: v.title || 'Untitled video',
                    folder: 'Bunny Stream',
                    kind: 'video',
                    size: Number(v.storageSize) || 0,
                    seconds: Number(v.length) || 0,
                    uploadedAt: bunnyUploadedAt(v).toISOString(),
                    state: videoState(v, usedIn.length > 0),
                    usedIn,
                });
            }
        } else {
            console.error('media-library: Bunny list failed:', videos);
        }
        files.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
        return NextResponse.json({
            files,
            ...(Array.isArray(videos) ? {} : { bunnyError: 'Couldn’t load the videos from Bunny Stream. Try again in a moment.' }),
        }, { headers: noStore });
    } catch (err) {
        console.error('media-library list:', err);
        return fail('Couldn’t load the file library.', 500);
    }
}

async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
    try {
        const body = await req.json();
        return body && typeof body === 'object' ? body : {};
    } catch {
        return {};
    }
}

/** What a lesson stores for a library file, or an error to show. */
async function lessonContentFor(admin: SupabaseClient, fileId: string):
    Promise<{ contentUrl: string; contentType: ContentType } | { error: string; status: number }> {
    if (fileId.startsWith(BUNNY_PREFIX)) {
        const videoId = fileId.slice(BUNNY_PREFIX.length);
        const cfg = bunnyConfig();
        if (!isBunnyVideoId(videoId) || !cfg) return { error: 'That video isn’t in the library.', status: 404 };
        const video = await bunnyGetVideo(cfg, videoId);
        if (!video) return { error: 'That video isn’t in the library any more.', status: 404 };
        if (video.status === 5 || video.status === 6) return { error: 'That video failed to process in Bunny. Upload it again.', status: 409 };
        if (video.status === 0) return { error: 'That video hasn’t finished uploading.', status: 409 };
        return { contentUrl: BUNNY_PREFIX + videoId, contentType: 'video' };
    }
    if (fileId.startsWith(STORAGE_PREFIX)) {
        const path = fileId.slice(STORAGE_PREFIX.length);
        const bucket = admin.storage.from(COURSE_CONTENT_BUCKET);
        const { data: found } = await bucket.exists(path);
        if (!path || !found) return { error: 'That file isn’t in the library any more.', status: 404 };
        return { contentUrl: bucket.getPublicUrl(path).data.publicUrl, contentType: contentTypeFor(path) };
    }
    return { error: 'fileId is required', status: 400 };
}

export async function POST(req: NextRequest) {
    const admin = await adminClient();
    if (!admin) return fail('Admins only', 403);
    const { lessonId, fileId } = await readJson(req);
    if (typeof lessonId !== 'string' || !lessonId || typeof fileId !== 'string') return fail('lessonId and fileId are required', 400);
    try {
        const { data: target } = await admin.from('topics').select('lesson_type').eq('id', lessonId).maybeSingle();
        if (!target) return fail('Topic not found', 404);
        const content = await lessonContentFor(admin, fileId);
        if ('error' in content) return fail(content.error, content.status);
        const mismatch = lessonFileMismatch(target.lesson_type, content.contentType);
        if (mismatch) return fail(mismatch, 409);
        const { data: lesson, error } = await admin.from('topics')
            .update({ content_url: content.contentUrl, content_type: content.contentType })
            .eq('id', lessonId)
            .select('id')
            .maybeSingle();
        if (error) throw new Error(error.message);
        if (!lesson) return fail('Topic not found', 404);
        return NextResponse.json({ ok: true }, { headers: noStore });
    } catch (err) {
        console.error('media-library attach:', err);
        return fail('Couldn’t attach the file. Try again.', 500);
    }
}

export async function DELETE(req: NextRequest) {
    const admin = await adminClient();
    if (!admin) return fail('Admins only', 403);
    const fileId = req.nextUrl.searchParams.get('fileId') ?? '';
    try {
        const used = (await lessonUses(admin)).get(fileId) ?? [];
        if (used.length > 0) {
            return fail(`This file is used by ${used.length === 1 ? '1 topic' : `${used.length} topics`}. Give ${used.length === 1 ? 'it' : 'them'} a different file first.`, 409);
        }
        if (fileId.startsWith(BUNNY_PREFIX)) {
            const videoId = fileId.slice(BUNNY_PREFIX.length);
            const cfg = bunnyConfig();
            if (!isBunnyVideoId(videoId) || !cfg) return fail('That video isn’t in the library.', 404);
            const video = await bunnyGetVideo(cfg, videoId);
            if (video && videoState(video, false) === 'uploading') {
                return fail('This video may still be uploading. Try again once it’s finished.', 409);
            }
            await bunnyDeleteVideo(cfg, videoId);
        } else if (fileId.startsWith(STORAGE_PREFIX) && fileId.length > STORAGE_PREFIX.length) {
            const { error } = await admin.storage.from(COURSE_CONTENT_BUCKET).remove([fileId.slice(STORAGE_PREFIX.length)]);
            if (error) throw new Error(error.message);
        } else {
            return fail('fileId is required', 400);
        }
        return NextResponse.json({ ok: true }, { headers: noStore });
    } catch (err) {
        console.error('media-library delete:', err);
        return fail('Couldn’t delete the file. Try again.', 500);
    }
}
