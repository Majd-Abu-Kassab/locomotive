'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, FileText, NotebookPen } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useSupabase } from '@/contexts/SupabaseContext';
import { getRecentlyEdited, PageMeta } from '@/lib/notive/api';
import { pageTitle } from '@/lib/notive/tree';
import { timeAgo } from '@/lib/notive/format';

// The dashboard's Notive card, for every student: the latest notes, or an
// invitation to start.

type Recent = PageMeta & { search_text: string };

export default function NotiveCard() {
    const { user } = useAuth();
    const supabase = useSupabase();
    const [pages, setPages] = useState<Recent[] | null>(null);

    useEffect(() => {
        if (!user) return;
        getRecentlyEdited(supabase, user.id, 4)
            .then(setPages)
            // Shown as an invitation if the notes can't be read right now.
            .catch(() => setPages([]));
    }, [supabase, user]);

    const has = !!pages && pages.length > 0;

    return (
        <div className="card dash-notive">
            <div className="dash-card-header">
                <h2><NotebookPen size={18} /> Notive</h2>
                {has && <Link href="/notive" className="btn btn-ghost btn-sm">Open notebook <ArrowRight size={14} /></Link>}
            </div>
            {pages === null ? (
                <div className="dash-notive-skeleton skeleton" />
            ) : has ? (
                <div className="dash-notive-list">
                    {pages.map(p => {
                        const line = p.search_text.split('\n').find(l => l.trim()) ?? '';
                        return (
                            <Link key={p.id} href={`/notive?page=${p.id}`} className="dash-notive-item">
                                <FileText size={16} />
                                <span className="dash-notive-text">
                                    <strong dir="auto">{pageTitle(p)}</strong>
                                    {line && <span dir="auto">{line.slice(0, 120)}</span>}
                                </span>
                                <span className="dash-notive-when">{timeAgo(p.updated_at)}</span>
                            </Link>
                        );
                    })}
                </div>
            ) : (
                <div className="dash-notive-empty">
                    <p>
                        Keep your own notes next to your studies: folders for each subject, equations, chemical formulas and tables.
                        Only you can see them.
                    </p>
                    <Link href="/notive" className="btn btn-primary">Start your notebook <ArrowRight size={16} /></Link>
                </div>
            )}
        </div>
    );
}
