'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { getHTMLFromFragment, getSchema } from '@tiptap/core';
import { Loader2, Printer } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useSupabase } from '@/contexts/SupabaseContext';
import { FolderRow, PageFull, getPagesForExport, getTree } from '@/lib/notive/api';
import { cleanDoc, docText } from '@/lib/notive/doc';
import { buildIndex, folderPath, pageTitle, subtreeIds } from '@/lib/notive/tree';
import { renderLatexInto } from '@/components/equations/katex';
import { readOnlyExtensions } from '@/components/notive/editor/extensions';
import { formatDateTime } from '@/lib/notive/format';
import '@/components/notive/notive.css';
import './print.css';

/**
 * A page, a folder or the whole notebook on one printable sheet. The
 * browser's "Save as PDF" makes the file, so equations and tables come out
 * as on screen. Always light, whatever the site's theme.
 */
function PrintView() {
    const params = useSearchParams();
    const pageId = params.get('page');
    const folderId = params.get('folder');
    const { user, loading } = useAuth();
    const userId = user?.id;
    const supabase = useSupabase();
    const [data, setData] = useState<{ title: string; pages: PageFull[]; folders: FolderRow[] } | 'error' | null>(null);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!userId) return;
        (async () => {
            const tree = await getTree(supabase, userId);
            const index = buildIndex(tree.folders, tree.pages, 'manual');
            let pages: PageFull[];
            let title = 'My notebook';
            if (pageId) {
                pages = await getPagesForExport(supabase, userId, { pageId });
                title = pages[0] ? pageTitle(pages[0]) : 'Page';
            } else if (folderId) {
                const ids = subtreeIds(index, folderId);
                pages = await getPagesForExport(supabase, userId, { folderIds: ids });
                title = index.folders.get(folderId)?.name ?? 'Folder';
            } else {
                pages = await getPagesForExport(supabase, userId, {});
            }
            // In the notebook's order: top-level pages, then each folder in turn.
            const order = new Map<string, number>();
            let n = 0;
            const walk = (parent: string | null) => {
                for (const p of index.childPages.get(parent) ?? []) order.set(p.id, n++);
                for (const f of index.childFolders.get(parent) ?? []) walk(f.id);
            };
            walk(null);
            pages.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
            setData({ title, pages, folders: tree.folders });
        })().catch(err => {
            console.error('Notive export load error:', err);
            setData('error');
        });
    }, [userId, supabase, pageId, folderId]);

    const rendered = useMemo(() => {
        if (!data || data === 'error') return [];
        const schema = getSchema(readOnlyExtensions());
        const index = buildIndex(data.folders, [], 'manual');
        return data.pages.map(p => {
            let html: string;
            try {
                html = getHTMLFromFragment(schema.nodeFromJSON(cleanDoc(p.content)).content, schema);
            } catch {
                html = '';
            }
            return { page: p, html, text: html ? '' : docText(cleanDoc(p.content)), path: folderPath(index, p.folder_id) };
        });
    }, [data]);

    // Equations as formulas, and every collapsible section open.
    useEffect(() => {
        const root = ref.current;
        if (!root) return;
        root.querySelectorAll<HTMLElement>('[data-type="inline-math"], [data-type="block-math"]').forEach(el => {
            renderLatexInto(el, el.dataset.latex ?? '', el.dataset.type === 'block-math');
        });
        root.querySelectorAll('details').forEach(d => d.setAttribute('open', ''));
        root.querySelectorAll('[data-type="detailsContent"]').forEach(d => d.removeAttribute('hidden'));
        root.querySelectorAll('a[href]').forEach(a => a.setAttribute('target', '_blank'));
    }, [rendered]);

    if (loading || (user && data === null)) {
        return <div className="nv-print"><div className="nv-print-inner"><Loader2 size={28} className="nv-spin" /></div></div>;
    }
    if (data === 'error' || data === null) {
        return <div className="nv-print"><div className="nv-print-inner"><p>Couldn’t load your notes. Please close this tab and try again.</p></div></div>;
    }

    return (
        <div className="nv-print">
            <div className="nv-print-inner" ref={ref}>
                <div className="nv-print-bar">
                    <div>
                        <h1>{pageId ? 'Notive page' : data.title}</h1>
                        <p>{data.pages.length} page{data.pages.length === 1 ? '' : 's'} · {new Date().toLocaleDateString()}</p>
                    </div>
                    <button className="btn btn-primary" onClick={() => window.print()}>
                        <Printer size={16} /> Save as PDF
                    </button>
                </div>
                <p className="nv-print-tip">In the print window, choose <strong>Save as PDF</strong> as the destination.</p>

                {rendered.length === 0 && <p>There are no pages here yet.</p>}

                {rendered.map(({ page, html, text, path }) => (
                    <article key={page.id} className="nv-print-page">
                        <div className="nv-print-path">{path || 'Notebook'} · edited {formatDateTime(page.updated_at)}</div>
                        <h2 className="nv-print-title" dir="auto">{pageTitle(page)}</h2>
                        {html
                            ? <div className="nv-prose" dangerouslySetInnerHTML={{ __html: html }} />
                            : <div className="nv-prose" style={{ whiteSpace: 'pre-wrap' }}>{text}</div>}
                    </article>
                ))}
            </div>
        </div>
    );
}

export default function NotivePrintPage() {
    return (
        <Suspense fallback={null}>
            <PrintView />
        </Suspense>
    );
}
