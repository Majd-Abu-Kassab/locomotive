'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { RichTextPreview } from '@/components/RichTextEditor';

// A question's answer options, with strike-out: while answering, the student
// can cross out options they've ruled out, as on the paper IMAT. Three ways,
// all the same: the "ab" button at the end of each option, a right-click on
// the option, or a long press on it (touch). Doing it again restores it.
// Picking the option itself never strikes it.
//
// Struck options move below the rest under an "Eliminated" line (each group
// keeps A→E order), sliding there so the student sees where they went. In
// review everything is back in A→E order, struck ones tagged.

const LONG_PRESS_MS = 500;
/** A finger moving further than this is scrolling, not pressing. */
const PRESS_SLOP_PX = 10;
const MOVE_MS = 200;
/** The time, in handlers and effects only (never while rendering). */
const now = () => Date.now();

const letter = (i: number) => String.fromCharCode(65 + i);
const optionText = (opt: unknown) => (typeof opt === 'string' && /^[A-E]\) /.test(opt) ? opt.substring(3) : String(opt));

interface Props {
    /** Which question this is: rows only slide when the same question changes. */
    questionKey: number;
    options: unknown[];
    /** After submitting: read-only, A→E order, the marking shown. */
    review: boolean;
    picked: number | null | undefined;
    /** Known in review only. */
    correct?: number;
    eliminated: number[];
    onSelect: (option: number) => void;
    onStrike: (option: number) => void;
}

export default function OptionList({ questionKey, options, review, picked, correct, eliminated, onSelect, onStrike }: Props) {
    // An option removed since (question edited) is ignored.
    const struck = new Set(eliminated.filter(i => i >= 0 && i < options.length));
    const all = options.map((_, i) => i);
    const inPlay = review ? all : all.filter(i => !struck.has(i));
    const out = review ? [] : all.filter(i => struck.has(i));
    const orderKey = [...inPlay, -1, ...out].join(',');

    const rowRefs = useRef(new Map<number, HTMLDivElement>());
    const strikeRefs = useRef(new Map<number, HTMLButtonElement>());
    // Where each row was on screen just before a change (to slide from there).
    const before = useRef<{ question: number; tops: Map<number, number> } | null>(null);
    // Rows still sliding: a click on one is ignored, since it isn't the row
    // that was under the pointer a moment ago.
    const movingUntil = useRef(new Map<number, number>());
    // Keyboard: the strike button to keep focus on once its row has moved.
    const refocus = useRef<number | null>(null);
    const press = useRef<{ x: number; y: number; timer: number } | null>(null);
    // A long press already struck the option: swallow the tap that ends it.
    const swallowUntil = useRef(0);

    const capture = () => {
        const tops = new Map<number, number>();
        rowRefs.current.forEach((el, i) => tops.set(i, el.getBoundingClientRect().top));
        before.current = { question: questionKey, tops };
    };

    useLayoutEffect(() => {
        const prev = before.current;
        before.current = null;
        if (refocus.current !== null) {
            strikeRefs.current.get(refocus.current)?.focus({ preventScroll: true });
            refocus.current = null;
        }
        if (!prev || prev.question !== questionKey) return;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const until = now() + MOVE_MS;
        rowRefs.current.forEach((el, i) => {
            const from = prev.tops.get(i);
            if (from === undefined) return;
            el.getAnimations?.().forEach(a => a.cancel());
            const dy = from - el.getBoundingClientRect().top;
            if (Math.abs(dy) < 1) return;
            el.animate?.([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: 'ease-out' });
            movingUntil.current.set(i, until);
        });
    }, [orderKey, questionKey]);

    const cancelPress = () => {
        if (press.current) clearTimeout(press.current.timer);
        press.current = null;
    };
    // Handing in (e.g. the clock ran out) mid-press: nothing more is struck.
    useEffect(() => {
        if (!review) return;
        if (press.current) clearTimeout(press.current.timer);
        press.current = null;
    }, [review]);

    const isMoving = (i: number) => (movingUntil.current.get(i) ?? 0) > now();

    const strike = (i: number, keepFocus: boolean) => {
        if (review || isMoving(i)) return;
        capture();
        if (keepFocus) refocus.current = i;
        onStrike(i);
    };

    const select = (i: number) => {
        if (review || isMoving(i) || now() < swallowUntil.current) return;
        capture();
        onSelect(i);
    };

    const longPressed = (i: number) => {
        swallowUntil.current = now() + 800;
        navigator.vibrate?.(15);
        strike(i, false);
    };

    const onPointerDown = (i: number) => (e: React.PointerEvent) => {
        if (review || e.pointerType === 'mouse') return;
        cancelPress();
        const timer = window.setTimeout(() => {
            press.current = null;
            longPressed(i);
        }, LONG_PRESS_MS);
        press.current = { x: e.clientX, y: e.clientY, timer };
    };

    const onPointerMove = (e: React.PointerEvent) => {
        const p = press.current;
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP_PX) cancelPress();
    };

    // Right-click (desktop). On Android a long press also ends up here: it
    // counts once, whichever comes first. Only the option rows take over the
    // browser menu this way.
    const onContextMenu = (i: number) => (e: React.MouseEvent) => {
        if (review) return;
        e.preventDefault();
        if (press.current) {
            cancelPress();
            longPressed(i);
            return;
        }
        if (now() < swallowUntil.current) return;
        strike(i, false);
    };

    const row = (i: number) => {
        const isStruck = struck.has(i);
        const isPick = picked === i;
        const isKey = review && i === correct;
        const isWrongPick = review && isPick && i !== correct;
        const cls = [
            'test-option-row',
            !review && isPick && 'selected',
            review && 'review',
            isKey && 'correct',
            isWrongPick && 'incorrect',
            isStruck && 'struck',
        ].filter(Boolean).join(' ');
        return (
            <div
                key={i}
                ref={el => { if (el) rowRefs.current.set(i, el); else rowRefs.current.delete(i); }}
                className={cls}
                onContextMenu={onContextMenu(i)}
            >
                <button
                    type="button"
                    className="test-option"
                    onClick={() => select(i)}
                    disabled={review}
                    onPointerDown={onPointerDown(i)}
                    onPointerMove={onPointerMove}
                    onPointerUp={cancelPress}
                    onPointerCancel={cancelPress}
                    onPointerLeave={cancelPress}
                >
                    <span className="test-option-letter">
                        {isKey ? <Check size={16} /> : isWrongPick ? <X size={16} /> : letter(i)}
                    </span>
                    <span className="test-option-text"><RichTextPreview text={optionText(options[i])} /></span>
                    {/* A line through text isn't read out */}
                    {isStruck && <span className="test-sr-only"> (eliminated)</span>}
                    {review && (isKey || isWrongPick || isStruck) && (
                        <span className="test-option-tags">
                            {isKey && <span className="test-option-tag key">{isPick ? 'Your answer · Correct' : 'Correct answer'}</span>}
                            {isWrongPick && <span className="test-option-tag pick">Your answer</span>}
                            {isStruck && <span className="test-option-tag struck">You eliminated this</span>}
                        </span>
                    )}
                </button>
                {!review && (
                    <button
                        type="button"
                        ref={el => { if (el) strikeRefs.current.set(i, el); else strikeRefs.current.delete(i); }}
                        className="test-strike-btn"
                        aria-pressed={isStruck}
                        aria-label={`${isStruck ? 'Restore' : 'Eliminate'} option ${letter(i)}`}
                        title={isStruck ? 'Restore this option' : 'Eliminate this option'}
                        onClick={e => strike(i, e.detail === 0 || document.activeElement === e.currentTarget)}
                    >
                        <span aria-hidden="true" className="test-strike-ab">ab</span>
                    </button>
                )}
            </div>
        );
    };

    // One list, so a row that's struck or restored is moved, not rebuilt.
    const rows = inPlay.map(row);
    if (out.length > 0) {
        rows.push(<div key="divider" className="test-options-divider" role="separator">Eliminated</div>, ...out.map(row));
    }
    return <div className="test-options">{rows}</div>;
}
