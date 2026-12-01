// Lesson files: what kind a file is, and where an uploaded one lives.
// Shared by the admin page and the server routes (no secrets here).

export const COURSE_CONTENT_BUCKET = 'course-content';
export const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v'];

export type ContentType = 'video' | 'pdf' | 'presentation' | 'file';

const extension = (fileName: string) => fileName.split('.').pop()?.toLowerCase() || '';

/** The lesson content_type for a file, from its extension. */
export function contentTypeFor(fileName: string): ContentType {
    const ext = extension(fileName);
    if (ext === 'pdf') return 'pdf';
    if (ext === 'pptx' || ext === 'ppt') return 'presentation';
    if (VIDEO_EXTENSIONS.includes(ext)) return 'video';
    return 'file';
}

/**
 * Whether a lesson shows this kind of file: video lessons play videos, PDF
 * lessons show PDFs and slides, quizzes show no file. Null if it fits,
 * otherwise why not.
 */
export function lessonFileMismatch(lessonType: string | null | undefined, kind: ContentType): string | null {
    if (lessonType === 'video') return kind === 'video' ? null : 'This is a video topic, so it can only use videos.';
    if (lessonType === 'pdf') return kind === 'pdf' || kind === 'presentation' ? null : 'This is a PDF topic, so it can only use PDFs and presentations.';
    if (lessonType === 'quiz') return 'Quiz topics don’t show files.';
    return null;
}

/**
 * Where an upload goes in the bucket: the course's folder, then the time and
 * the file's own name, so the file library can show the name people know.
 */
export function uploadPath(courseId: string, fileName: string): string {
    const dot = fileName.lastIndexOf('.');
    const base = dot > 0 ? fileName.slice(0, dot) : fileName;
    const ext = dot > 0 ? extension(fileName).replace(/[^a-z0-9]/g, '') : '';
    // Storage keys allow only plain letters, digits and a few symbols.
    const safe = base.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\w .()-]+/g, '-').replace(/-{2,}/g, '-').replace(/\s+/g, ' ')
        .trim().slice(0, 80) || 'file';
    return `${courseId}/${Date.now()}-${safe}${ext ? `.${ext}` : ''}`;
}

/**
 * The bucket path in a lesson's content_url, or null if it isn't one of our
 * uploads. Lessons store the bucket's public-style URL from upload time:
 *   https://<project>.supabase.co/storage/v1/object/public/course-content/<path>
 */
export function storagePath(contentUrl: string | null | undefined): string | null {
    if (!contentUrl) return null;
    const marker = `/storage/v1/object/public/${COURSE_CONTENT_BUCKET}/`;
    const at = contentUrl.indexOf(marker);
    if (at === -1) return null;
    return decodeURIComponent(contentUrl.slice(at + marker.length).split('?')[0]);
}

/** A readable name for a file in the bucket: newer uploads keep the name they were uploaded with. */
export function storageFileName(path: string): string {
    const file = path.split('/').pop() || path;
    return file.replace(/^\d{13}-/, '');
}
