import { NextRequest, NextResponse } from 'next/server';
import { SupabaseClient } from '@supabase/supabase-js';
import { adminClient } from '@/lib/adminServer';
import {
    BUNNY_PREFIX, bunnyConfig, bunnyCreateVideo, bunnyDeleteVideo, bunnyUploadAuth, isBunnyVideoId,
} from '@/lib/bunny';

// Admin uploads of lesson videos to Bunny Stream (see lib/bunny.ts).
//   GET                     → { configured }: whether videos go to Bunny
//   POST   { lessonId, fileName } → creates the video in Bunny and returns what
//                             the browser needs to upload the file straight there
//   PATCH  { lessonId, videoId } → the upload finished: the lesson now plays
//                             that video. The one it played before stays in the
//                             file library (api/admin/media-library) for reuse.
//   DELETE ?videoId=…       → removes a video no lesson uses (a failed or
//                             cancelled upload)
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };
// Long enough for a big lecture on a slow connection; it only allows
// uploading into the one video created for it.
const UPLOAD_SECONDS = 12 * 60 * 60;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
    try {
        const body = await req.json();
        return body && typeof body === 'object' ? body : {};
    } catch {
        return {};
    }
}

export async function GET() {
    if (!await adminClient()) return fail('Admins only', 403);
    return NextResponse.json({ configured: !!bunnyConfig() }, { headers: noStore });
}

export async function POST(req: NextRequest) {
    const admin = await adminClient();
    if (!admin) return fail('Admins only', 403);
    const cfg = bunnyConfig();
    if (!cfg) return fail('The video service isn’t set up yet', 501);

    const { lessonId, fileName } = await readJson(req);
    if (typeof lessonId !== 'string' || !lessonId) return fail('lessonId is required', 400);
    const { data: lesson } = await admin.from('topics').select('id, name').eq('id', lessonId).maybeSingle();
    if (!lesson) return fail('Lesson not found', 404);

    try {
        // Named after the uploaded file, as the file library and Bunny's dashboard show it.
        const title = (typeof fileName === 'string' && fileName.trim() ? fileName.trim() : lesson.name).slice(0, 200);
        const videoId = await bunnyCreateVideo(cfg, title);
        return NextResponse.json({ ...bunnyUploadAuth(cfg, videoId, UPLOAD_SECONDS), title }, { headers: noStore });
    } catch (err) {
        console.error('bunny-upload start:', err);
        return fail('Couldn’t reach the video service. Try again in a moment.', 502);
    }
}

export async function PATCH(req: NextRequest) {
    const admin = await adminClient();
    if (!admin) return fail('Admins only', 403);
    const cfg = bunnyConfig();
    if (!cfg) return fail('The video service isn’t set up yet', 501);

    const { lessonId, videoId } = await readJson(req);
    if (typeof lessonId !== 'string' || !lessonId || !isBunnyVideoId(videoId)) return fail('lessonId and videoId are required', 400);

    const { data: lesson, error } = await admin.from('topics')
        .update({ content_url: BUNNY_PREFIX + videoId, content_type: 'video' })
        .eq('id', lessonId)
        .select('id')
        .maybeSingle();
    if (error) {
        console.error('bunny-upload finish:', error);
        return fail('The video uploaded, but couldn’t be attached to the lesson. Try again.', 500);
    }
    if (!lesson) return fail('Lesson not found', 404);
    return NextResponse.json({ ok: true }, { headers: noStore });
}

export async function DELETE(req: NextRequest) {
    const admin = await adminClient();
    if (!admin) return fail('Admins only', 403);
    const videoId = req.nextUrl.searchParams.get('videoId');
    if (!isBunnyVideoId(videoId)) return fail('videoId is required', 400);
    if (!bunnyConfig()) return fail('The video service isn’t set up yet', 501);
    const deleted = await deleteIfUnused(admin, videoId);
    return NextResponse.json({ deleted }, { headers: noStore });
}

/** Deletes a Bunny video unless a lesson still plays it. True if deleted. */
async function deleteIfUnused(admin: SupabaseClient, videoId: string): Promise<boolean> {
    const cfg = bunnyConfig();
    if (!cfg) return false;
    const { count, error } = await admin.from('topics')
        .select('id', { count: 'exact', head: true })
        .eq('content_url', BUNNY_PREFIX + videoId);
    if (error || count !== 0) return false;
    try {
        await bunnyDeleteVideo(cfg, videoId);
        return true;
    } catch (err) {
        // Not fatal: it only leaves an unused video in Bunny's library.
        console.error('bunny-upload delete:', err);
        return false;
    }
}
