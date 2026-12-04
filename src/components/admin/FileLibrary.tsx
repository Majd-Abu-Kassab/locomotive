'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, FolderOpen, Loader2, Presentation, RefreshCw, Search, Trash2, Video, File as FileIcon } from 'lucide-react';
import { lessonFileMismatch } from '@/lib/courseContent';
import {
    attachLibraryFile, deleteLibraryFile, formatBytes, formatDuration, listLibrary, type LibraryFile,
} from '@/lib/mediaLibrary';

type Filter = 'all' | 'video' | 'pdf' | 'presentation' | 'unused';

const KIND_LABEL: Record<LibraryFile['kind'], string> = { video: 'Video', pdf: 'PDF', presentation: 'Slides', file: 'File' };
const STATE_LABEL: Partial<Record<LibraryFile['state'], { text: string; title: string; className: string }>> = {
    processing: { text: 'Processing', title: 'Bunny is preparing this video; it plays in a few minutes.', className: 'badge-warning' },
    uploading: { text: 'Uploading', title: 'This video is new and may still be uploading.', className: 'badge-warning' },
    failed: { text: 'Failed', title: 'This video didn’t upload or process. Delete it and upload it again.', className: 'badge-danger' },
};

function KindIcon({ kind }: { kind: LibraryFile['kind'] }) {
    if (kind === 'video') return <Video size={16} style={{ color: '#ef4444', flexShrink: 0 }} />;
    if (kind === 'pdf') return <FileText size={16} style={{ color: 'var(--color-warning)', flexShrink: 0 }} />;
    if (kind === 'presentation') return <Presentation size={16} style={{ color: '#7C6CF0', flexShrink: 0 }} />;
    return <FileIcon size={16} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />;
}

// The site's buttons don't look different when disabled.
const dimmed = (off: boolean) => (off ? { opacity: 0.45, cursor: 'not-allowed' } : {});

const dateLabel = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

/**
 * Every lesson file already uploaded. Any of them can be used by the lesson
 * chosen in "Upload Content" (any course), so a file is uploaded once and
 * used anywhere. Files stay until they're deleted here.
 */
export default function FileLibrary({ lesson, refreshKey, onAttached, toast }: {
    /** The lesson chosen in Upload Content, or null. */
    lesson: { id: string; name: string; type: string } | null;
    /** Changes after an upload, to reload the list. */
    refreshKey: number;
    onAttached: () => void;
    toast: (message: string, type: 'success' | 'error') => void;
}) {
    const [files, setFiles] = useState<LibraryFile[] | null>(null);
    const [loadError, setLoadError] = useState('');
    const [bunnyError, setBunnyError] = useState('');
    const [busyId, setBusyId] = useState('');
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<Filter>('all');
    // Loads again after an upload (refreshKey), Reload, or using a file.
    const [reloads, setReloads] = useState(0);
    const want = `${refreshKey}:${reloads}`;
    const [loaded, setLoaded] = useState('');
    const loading = loaded !== want;
    const load = useCallback(() => setReloads(n => n + 1), []);

    useEffect(() => {
        let cancelled = false;
        listLibrary().then(result => {
            if (cancelled) return;
            setFiles(result.files);
            setBunnyError(result.bunnyError ?? '');
            setLoadError('');
            setLoaded(want);
        }, err => {
            if (cancelled) return;
            setLoadError(err instanceof Error ? err.message : 'Couldn’t load the file library.');
            setLoaded(want);
        });
        return () => { cancelled = true; };
    }, [want]);

    const lessonType = lesson?.type;
    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        const matching = (files ?? []).filter(f => {
            if (filter === 'unused' ? f.usedIn.length > 0 : filter !== 'all' && f.kind !== filter) return false;
            if (!q) return true;
            return [f.name, f.folder, ...f.usedIn.flatMap(u => [u.lesson, u.module, u.course])]
                .some(text => text.toLowerCase().includes(q));
        });
        // With a topic chosen, the files it can use come first (newest first within each part).
        if (!lessonType) return matching;
        const fits = (f: LibraryFile) => !lessonFileMismatch(lessonType, f.kind);
        return [...matching.filter(fits), ...matching.filter(f => !fits(f))];
    }, [files, query, filter, lessonType]);

    const unused = (files ?? []).filter(f => f.usedIn.length === 0);
    const totalSize = (files ?? []).reduce((sum, f) => sum + f.size, 0);
    const unusedSize = unused.reduce((sum, f) => sum + f.size, 0);

    const attach = async (file: LibraryFile) => {
        if (!lesson) return;
        setBusyId(file.id);
        try {
            await attachLibraryFile(lesson.id, file.id);
            toast(`The topic “${lesson.name}” now uses ${file.name}. Any file it had before is still here in the library.`, 'success');
            onAttached();
            load();
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Couldn’t attach the file.', 'error');
        }
        setBusyId('');
    };

    const remove = async (file: LibraryFile) => {
        if (!confirm(`Delete “${file.name}” for good? This can’t be undone.`)) return;
        setBusyId(file.id);
        try {
            await deleteLibraryFile(file.id);
            toast(`Deleted ${file.name}.`, 'success');
            setFiles(prev => prev?.filter(f => f.id !== file.id) ?? prev);
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Couldn’t delete the file.', 'error');
        }
        setBusyId('');
    };

    return (
        <div className="card" style={{ marginTop: 'var(--space-6)' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <FolderOpen size={18} /> File library
                </h3>
                <button className="btn btn-ghost btn-sm" onClick={load} disabled={loading} style={dimmed(loading)} aria-label="Reload the file library">
                    <RefreshCw size={14} style={loading ? { animation: 'spin 1s linear infinite' } : undefined} /> Reload
                </button>
            </div>
            <p className="text-secondary text-sm" style={{ marginBottom: 'var(--space-2)' }}>
                Every video, PDF and presentation you’ve uploaded. Use any of them in another topic, in any course, without uploading it again.
                Files stay here when their topic is deleted or gets a different file; delete the ones you no longer need to free up space.
                Only files no topic uses (marked <strong>Not used</strong>) have a delete button, so a lesson never loses its file.
            </p>
            <p className="text-xs text-secondary" style={{ marginBottom: 'var(--space-4)' }}>
                Who can open a file depends on the topic: a file used in a free topic can be opened by anyone through that topic.
            </p>

            <div role="status" className="text-sm" style={{
                padding: 'var(--space-2) var(--space-3)', borderRadius: 'var(--radius-sm)', marginBottom: 'var(--space-4)',
                background: 'var(--bg-glass)', border: '1px solid var(--border-primary)',
            }}>
                {!lesson
                    ? <>To use a file, first choose a course and topic in <strong>Upload Content</strong> above.</>
                    : lesson.type === 'quiz'
                        ? <><strong>{lesson.name}</strong> is a quiz topic: quizzes show questions, not files. Choose a video or PDF topic to use a file.</>
                        : <>Choosing {lesson.type === 'video' ? 'a video' : lesson.type === 'pdf' ? 'a PDF or presentation' : 'a file'} for the topic <strong>{lesson.name}</strong>.
                            {lesson.type === 'video' && ' It’s a video topic, so only videos can go in it; they’re listed first.'}
                            {lesson.type === 'pdf' && ' It’s a PDF topic, so only PDFs and presentations can go in it; they’re listed first.'}
                            {' '}Click <strong>Use in this topic</strong> on a file below.</>}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', marginBottom: 'var(--space-3)' }}>
                <div style={{ position: 'relative', flex: '1 1 220px' }}>
                    <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
                    <input
                        className="input"
                        placeholder="Search by file, topic or course…"
                        value={query}
                        onChange={e => setQuery(e.target.value)}
                        style={{ paddingLeft: 30, width: '100%' }}
                        aria-label="Search the file library"
                    />
                </div>
                <select className="select" value={filter} onChange={e => setFilter(e.target.value as Filter)} style={{ flex: '0 1 180px' }} aria-label="Show">
                    <option value="all">All files</option>
                    <option value="video">Videos</option>
                    <option value="pdf">PDFs</option>
                    <option value="presentation">Presentations</option>
                    <option value="unused">Not used by any topic</option>
                </select>
            </div>

            {files && (
                <p className="text-xs text-secondary" style={{ marginBottom: 'var(--space-3)' }}>
                    {files.length} {files.length === 1 ? 'file' : 'files'} · {formatBytes(totalSize)}
                    {unused.length > 0 && <> · {unused.length} not used by any topic ({formatBytes(unusedSize)})</>}
                </p>
            )}
            {bunnyError && <p className="text-sm" style={{ color: 'var(--color-warning)', marginBottom: 'var(--space-3)' }}>{bunnyError}</p>}

            {loadError ? (
                <p className="text-sm" style={{ color: 'var(--color-danger)' }}>{loadError}</p>
            ) : files === null ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', color: 'var(--text-secondary)' }}>
                    <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> Loading files…
                </div>
            ) : shown.length === 0 ? (
                <p className="text-sm text-secondary" style={{ textAlign: 'center', padding: 'var(--space-6)' }}>
                    {files.length === 0 ? 'Nothing uploaded yet. Files you upload above appear here.' : 'No files match.'}
                </p>
            ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    {shown.map(f => {
                        const here = !!lesson && f.usedIn.some(u => u.lessonId === lesson.id);
                        const usable = f.state === 'ready' || f.state === 'processing';
                        const mismatch = lesson ? lessonFileMismatch(lesson.type, f.kind) : null;
                        const blocked = !lesson || !usable || !!mismatch;
                        const state = STATE_LABEL[f.state];
                        const busy = busyId === f.id;
                        return (
                            <li key={f.id} style={{
                                display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-3)',
                                padding: 'var(--space-3)', background: 'var(--bg-glass)',
                                border: '1px solid var(--border-primary)', borderRadius: 'var(--radius-sm)',
                            }}>
                                <KindIcon kind={f.kind} />
                                <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <strong style={{ fontSize: 'var(--fs-sm)', overflowWrap: 'anywhere' }}>{f.name}</strong>
                                        {state && <span className={`badge ${state.className}`} style={{ fontSize: 9 }} title={state.title}>{state.text}</span>}
                                        {f.usedIn.length === 0 && <span className="badge" style={{ fontSize: 9 }}>Not used</span>}
                                    </div>
                                    <div className="text-xs text-secondary" style={{ marginTop: 2 }}>
                                        {[KIND_LABEL[f.kind], formatBytes(f.size), f.seconds ? formatDuration(f.seconds) : '', dateLabel(f.uploadedAt), f.folder]
                                            .filter(Boolean).join(' · ')}
                                    </div>
                                    {f.usedIn.length > 0 && (
                                        <div className="text-xs" style={{ marginTop: 4, color: 'var(--text-secondary)' }}>
                                            Used in:{' '}
                                            {f.usedIn.map((u, i) => (
                                                <span key={u.lessonId}>
                                                    {i > 0 && '; '}
                                                    {[u.course, u.module, u.lesson].filter(Boolean).join(' › ')}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', marginLeft: 'auto' }}>
                                    {here ? (
                                        <span className="badge badge-success" style={{ fontSize: 10 }}>In this topic</span>
                                    ) : mismatch ? (
                                        // Says why, instead of a greyed-out button that only explains on hover.
                                        <span className="text-xs text-secondary" title={mismatch} style={{ whiteSpace: 'nowrap' }}>
                                            {lesson?.type === 'quiz' ? 'Quizzes don’t use files' : `Can’t go in a ${lesson?.type === 'video' ? 'video' : 'PDF'} topic`}
                                        </span>
                                    ) : (
                                        <button
                                            className="btn btn-primary btn-sm"
                                            onClick={() => attach(f)}
                                            disabled={blocked || !!busyId}
                                            style={dimmed(blocked || (!!busyId && !busy))}
                                            title={!lesson ? 'Choose a course and topic in Upload Content first' : mismatch ?? (!usable ? 'This video can’t be used yet' : `Use this file in the topic “${lesson.name}”`)}
                                        >
                                            {busy ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : 'Use in this topic'}
                                        </button>
                                    )}
                                    {f.usedIn.length === 0 && (
                                        <button
                                            className="btn btn-ghost btn-sm"
                                            style={{ padding: 4, color: 'var(--color-danger)', ...dimmed(f.state === 'uploading' || (!!busyId && !busy)) }}
                                            onClick={() => remove(f)}
                                            disabled={f.state === 'uploading' || !!busyId}
                                            aria-label={`Delete ${f.name}`}
                                            title={f.state === 'uploading' ? 'This video may still be uploading' : 'Delete this file'}
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
