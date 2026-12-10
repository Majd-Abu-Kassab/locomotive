'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { BookX, ChevronDown, Loader2, Lock, X } from 'lucide-react';
import { useSupabase } from '@/contexts/SupabaseContext';
import { useToast } from '@/components/Toast';
import { RichTextPreview } from '@/components/RichTextEditor';
import {
    getMistakes, getMistakeFilters,
    MISTAKE_REASONS, MistakeFilters, MistakeItem, MistakePage, MistakeQuery, MistakeReason, MistakeTab,
} from '@/lib/api';
import MistakeEntry from './MistakeEntry';
import { shortDate } from './dates';

const PAGE_SIZE = 20;
const TABS: { key: MistakeTab; label: string }[] = [
    { key: 'to_review', label: 'To review' },
    { key: 'skipped', label: 'Skipped' },
    { key: 'understood', label: 'Understood' },
];
const reasonLabel = (r: MistakeReason) => MISTAKE_REASONS.find(x => x.key === r)?.label ?? r;
type Query = Omit<MistakeQuery, 'offset' | 'limit'>;

/** The first line as sent by the server, cut cleanly if it ends inside a formula. */
function previewText(item: MistakeItem): string {
    let text = item.preview;
    let cut = item.truncated;
    if ((text.match(/\$/g) ?? []).length % 2 === 1) {
        text = text.slice(0, text.lastIndexOf('$')).trimEnd();
        cut = true;
    }
    if (!text) return 'Question with a diagram';
    return cut ? `${text}…` : text;
}

/** The list, its tabs and filters, and the opened entry. Loads once userId is known. */
export default function MistakesView({ userId }: { userId: string | undefined }) {
    const supabase = useSupabase();
    const { addToast } = useToast();
    // From a test's results: /mistakes?test=<result id> opens filtered to that test.
    const params = useSearchParams();
    const [query, setQuery] = useState<Query>(() => ({ tab: 'to_review', sort: 'newest', testId: params.get('test') }));
    const [filters, setFilters] = useState<MistakeFilters | null>(null);
    const [page, setPage] = useState<MistakePage | null>(null);
    const [listLoading, setListLoading] = useState(true);
    const [moreLoading, setMoreLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    // Only the latest request may fill the list (filters can change quickly).
    const requestRef = useRef(0);

    const fetchList = useCallback(async (q: Query, autoTab = false) => {
        const id = ++requestRef.current;
        setListLoading(true);
        setError(null);
        try {
            let res = await getMistakes(supabase, { ...q, offset: 0, limit: PAGE_SIZE });
            // Arriving from a test: open the first tab with something in it.
            if (autoTab && res.counts[q.tab] === 0) {
                const tab = TABS.find(t => res.counts[t.key] > 0)?.key;
                if (tab) {
                    q = { ...q, tab };
                    res = await getMistakes(supabase, { ...q, offset: 0, limit: PAGE_SIZE });
                    if (id === requestRef.current) setQuery(q);
                }
            }
            if (id === requestRef.current) setPage(res);
        } catch {
            if (id === requestRef.current) setError('Your mistakes couldn’t be loaded. Check your connection and try again.');
        } finally {
            if (id === requestRef.current) setListLoading(false);
        }
    }, [supabase]);

    // First load, once signed in.
    const didLoadRef = useRef(false);
    useEffect(() => {
        if (!userId || didLoadRef.current) return;
        didLoadRef.current = true;
        getMistakeFilters(supabase).then(setFilters).catch(() => setFilters({ subjects: [], topics: [], tests: [] }));
        fetchList(query, !!query.testId);
    }, [userId, supabase, fetchList, query]);

    const change = (patch: Partial<Query>) => {
        const next = { ...query, ...patch };
        // A topic belongs to one subject: drop it when the subject changes.
        if (patch.subject !== undefined && next.topicId && filters) {
            const topic = filters.topics.find(t => t.id === next.topicId);
            if (patch.subject && topic?.subject !== patch.subject) next.topicId = null;
        }
        if (patch.testId === null && params.get('test')) {
            window.history.replaceState(null, '', '/mistakes');
        }
        setQuery(next);
        setOpenId(null);
        fetchList(next);
    };

    const loadMore = async () => {
        if (!page) return;
        const id = requestRef.current;
        setMoreLoading(true);
        try {
            const res = await getMistakes(supabase, { ...query, offset: page.items.length, limit: PAGE_SIZE });
            if (id !== requestRef.current) return;
            setPage(p => {
                if (!p) return p;
                const seen = new Set(p.items.map(x => x.question_id));
                return { ...res, items: [...p.items, ...res.items.filter(x => !seen.has(x.question_id))] };
            });
        } catch {
            addToast('Couldn’t load more. Please try again.', 'error');
        } finally {
            setMoreLoading(false);
        }
    };

    const updateItem = (questionId: string, patch: Partial<MistakeItem>) => {
        setPage(p => p && { ...p, items: p.items.map(x => x.question_id === questionId ? { ...x, ...patch } : x) });
    };

    // Understood, or moved back: it leaves this tab for another.
    const moveItem = (questionId: string, to: MistakeTab) => {
        setOpenId(null);
        setPage(p => p && {
            ...p,
            items: p.items.filter(x => x.question_id !== questionId),
            counts: { ...p.counts, [query.tab]: Math.max(0, p.counts[query.tab] - 1), [to]: p.counts[to] + 1 },
        });
    };

    // No copying questions out of the list (as on the test pages). Printing
    // is blocked in mistakes.css.
    const lastToastRef = useRef(-Infinity);
    const blockCopy = (e: React.SyntheticEvent) => {
        // The student's own card form, under an opened entry, works as normal.
        if (e.target instanceof Element && e.target.closest('.qf-form')) return;
        e.preventDefault();
        if ((e.type === 'copy' || e.type === 'cut') && e.timeStamp - lastToastRef.current > 3000) {
            lastToastRef.current = e.timeStamp;
            addToast('Copying questions is turned off.', 'warning');
        }
    };

    const counts = page?.counts ?? { to_review: 0, skipped: 0, understood: 0 };
    const anyFilter = !!(query.subject || query.topicId || query.testId || query.reason);
    const topics = (filters?.topics ?? []).filter(t => !query.subject || t.subject === query.subject);
    const tests = filters?.tests ?? [];
    const selectedTestMissing = !!query.testId && !tests.some(t => t.id === query.testId);
    const items = page?.items ?? [];
    const left = counts[query.tab] - items.length;
    const nothingAtAll = !anyFilter && counts.to_review + counts.skipped + counts.understood === 0;

    return (
        <div className="page-wrapper mk-page">
            <div className="page-header">
                <h1>My Mistakes</h1>
                <p>
                    Questions you got wrong or skipped in tests, so you can go back and understand why.
                    Review only: nothing here is scored, and it doesn’t use up a question.
                </p>
            </div>

            <div className="card mk-card">
                <div className="mk-tabs" role="tablist" aria-label="Status">
                    {TABS.map(t => (
                        <button
                            key={t.key}
                            type="button"
                            role="tab"
                            aria-selected={query.tab === t.key}
                            className={`mk-tab ${query.tab === t.key ? 'active' : ''}`}
                            onClick={() => query.tab !== t.key && change({ tab: t.key })}
                        >
                            {t.label}
                            {page && <span className="mk-tab-count">{counts[t.key]}</span>}
                        </button>
                    ))}
                    {page && <span className="mk-count" role="status">{counts.to_review} to review</span>}
                </div>

                <div className="mk-filters">
                    <select
                        className={`mk-filter ${query.subject ? 'set' : ''}`}
                        aria-label="Subject"
                        value={query.subject ?? ''}
                        onChange={e => change({ subject: e.target.value || null })}
                    >
                        <option value="">Subject: all</option>
                        {(filters?.subjects ?? []).map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <select
                        className={`mk-filter ${query.topicId ? 'set' : ''}`}
                        aria-label="Topic"
                        value={query.topicId ?? ''}
                        onChange={e => change({ topicId: e.target.value || null })}
                    >
                        <option value="">Topic: all</option>
                        {topics.map(t => <option key={t.id} value={t.id}>{query.subject ? t.name : `${t.subject} · ${t.name}`}</option>)}
                    </select>
                    <select
                        className={`mk-filter ${query.testId ? 'set' : ''}`}
                        aria-label="Test"
                        value={query.testId ?? ''}
                        onChange={e => change({ testId: e.target.value || null })}
                    >
                        <option value="">Test: all</option>
                        {selectedTestMissing && <option value={query.testId!}>The test you came from</option>}
                        {tests.map(t => <option key={t.id} value={t.id}>{t.name} · {shortDate(t.date)}</option>)}
                    </select>
                    {query.tab !== 'skipped' && (
                        <select
                            className={`mk-filter ${query.reason ? 'set' : ''}`}
                            aria-label="Reason"
                            value={query.reason ?? ''}
                            onChange={e => change({ reason: (e.target.value || null) as Query['reason'] })}
                        >
                            <option value="">Reason: all</option>
                            {MISTAKE_REASONS.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
                            <option value="none">No reason yet</option>
                        </select>
                    )}
                    <select
                        className="mk-filter mk-sort"
                        aria-label="Order"
                        value={query.sort ?? 'newest'}
                        onChange={e => change({ sort: e.target.value as Query['sort'] })}
                    >
                        <option value="newest">Newest first</option>
                        <option value="times_wrong">Most times wrong</option>
                    </select>
                    {anyFilter && (
                        <button
                            type="button"
                            className="mk-clear"
                            onClick={() => change({ subject: null, topicId: null, testId: null, reason: null })}
                        >
                            <X size={14} /> Clear filters
                        </button>
                    )}
                </div>

                {error ? (
                    <div className="mk-empty">
                        <p>{error}</p>
                        <button type="button" className="btn btn-secondary" onClick={() => fetchList(query)}>Try again</button>
                    </div>
                ) : !page || (listLoading && items.length === 0) ? (
                    <div className="mk-empty"><Loader2 size={24} className="mk-spin" /></div>
                ) : nothingAtAll ? (
                    <div className="mk-empty">
                        <BookX size={32} />
                        <p className="mk-empty-title">No mistakes yet</p>
                        <p>
                            When you get a question wrong or skip it in a test, it appears here
                            so you can go back over it.
                        </p>
                        <Link href="/create-test" className="btn btn-primary">Take a test</Link>
                    </div>
                ) : items.length === 0 ? (
                    <div className="mk-empty">
                        <p>
                            {anyFilter ? 'Nothing here with these filters.'
                                : query.tab === 'to_review' ? 'Nothing to review. You’re all caught up.'
                                    : query.tab === 'skipped' ? 'No skipped questions waiting.'
                                        : 'Nothing marked as understood yet.'}
                        </p>
                    </div>
                ) : (
                    <ul
                        className={`mk-list ${listLoading ? 'busy' : ''}`}
                        onCopy={blockCopy}
                        onCut={blockCopy}
                        onContextMenu={blockCopy}
                        onDragStart={blockCopy}
                    >
                        {items.map(item => {
                            const open = openId === item.question_id;
                            return (
                                <li key={item.question_id} className={`mk-item ${open ? 'open' : ''}`}>
                                    <button
                                        type="button"
                                        className="mk-row"
                                        aria-expanded={open}
                                        aria-controls={open ? `mk-entry-${item.question_id}` : undefined}
                                        onClick={() => setOpenId(open ? null : item.question_id)}
                                    >
                                        <span className="mk-row-main">
                                            <span className="mk-row-stem"><RichTextPreview text={previewText(item)} /></span>
                                            <span className="mk-row-meta">
                                                {[item.subject, item.topic, item.test_name, shortDate(item.at)].filter(Boolean).join(' · ')}
                                            </span>
                                        </span>
                                        <span className="mk-row-tags">
                                            {item.eliminated_correct && <span className="mk-tag warn">Eliminated the correct answer</span>}
                                            {item.times_wrong > 1 && <span className="mk-tag">Wrong {item.times_wrong} times</span>}
                                            {item.kind === 'wrong' && (item.reason
                                                ? <span className="mk-tag reason">{reasonLabel(item.reason)}</span>
                                                : <span className="mk-tag muted">No reason yet</span>)}
                                            {item.later_correct && <span className="mk-tag ok">Later answered correctly</span>}
                                            {item.updated && <span className="mk-tag muted">Question updated</span>}
                                        </span>
                                        <ChevronDown size={18} className="mk-row-chevron" aria-hidden="true" />
                                    </button>
                                    {open && (
                                        <MistakeEntry
                                            questionId={item.question_id}
                                            onChange={patch => updateItem(item.question_id, patch)}
                                            onMoved={to => moveItem(item.question_id, to)}
                                        />
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}

                {page && !error && left > 0 && items.length > 0 && (
                    <button type="button" className="btn btn-secondary mk-more" disabled={moreLoading} onClick={loadMore}>
                        {moreLoading ? <Loader2 size={16} className="mk-spin" /> : null}
                        Show more ({left} left)
                    </button>
                )}

                {page && page.locked > 0 && (
                    <p className="mk-locked">
                        <Lock size={14} />
                        {page.locked === 1 ? '1 mistake is' : `${page.locked} mistakes are`} locked because your access to
                        {page.locked === 1 ? ' its course' : ' their course'} has ended. {page.locked === 1 ? 'It comes' : 'They come'} back
                        if your access does.
                    </p>
                )}
            </div>
        </div>
    );
}
