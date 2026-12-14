'use client';

import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// A small dropdown: a button that opens a list. The list is placed in the
// page body so a scrolling toolbar or tree can't clip it.

interface MenuProps {
    label: ReactNode;
    title: string;
    className?: string;
    disabled?: boolean;
    /** Render the list; call close() after a choice. */
    children: (close: () => void) => ReactNode;
    align?: 'start' | 'end';
    /** Keep the editor's selection while the menu is used. */
    keepFocus?: boolean;
    pressed?: boolean;
}

export function Menu({ label, title, className, disabled, children, align = 'start', keepFocus = true, pressed }: MenuProps) {
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

    useLayoutEffect(() => {
        if (!open || !btn.current) return;
        const place = () => {
            const r = btn.current!.getBoundingClientRect();
            const w = panel.current?.offsetWidth ?? 200;
            const h = panel.current?.offsetHeight ?? 0;
            let left = align === 'end' ? r.right - w : r.left;
            left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
            let top = r.bottom + 4;
            if (h && top + h > window.innerHeight - 8 && r.top - h - 4 > 8) top = r.top - h - 4;
            setPos({ top, left });
        };
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [open, align]);

    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent | TouchEvent) => {
            const t = e.target as Node;
            if (panel.current?.contains(t) || btn.current?.contains(t)) return;
            setOpen(false);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setOpen(false);
                btn.current?.focus();
            }
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('touchstart', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('touchstart', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [open]);

    const close = () => setOpen(false);

    return (
        <>
            <button
                ref={btn}
                type="button"
                className={className ?? 'nv-tb-btn nv-tb-menu'}
                title={title}
                aria-label={title}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-pressed={pressed}
                disabled={disabled}
                onMouseDown={keepFocus ? e => e.preventDefault() : undefined}
                onClick={() => setOpen(o => !o)}
            >
                {label}
            </button>
            {open && typeof document !== 'undefined' && createPortal(
                <div
                    ref={panel}
                    className="nv-menu"
                    role="menu"
                    style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
                    onMouseDown={keepFocus ? e => { if (!(e.target as HTMLElement).closest('input, textarea, select')) e.preventDefault(); } : undefined}
                >
                    {children(close)}
                </div>,
                document.body,
            )}
        </>
    );
}

interface ItemProps {
    onClick: () => void;
    children: ReactNode;
    active?: boolean;
    danger?: boolean;
    disabled?: boolean;
    hint?: string;
    icon?: ReactNode;
}

export function MenuItem({ onClick, children, active, danger, disabled, hint, icon }: ItemProps) {
    return (
        <button
            type="button"
            role="menuitem"
            className={`nv-menu-item${active ? ' active' : ''}${danger ? ' danger' : ''}`}
            onClick={onClick}
            disabled={disabled}
        >
            {icon && <span className="nv-menu-icon">{icon}</span>}
            <span className="nv-menu-label">{children}</span>
            {hint && <span className="nv-menu-hint">{hint}</span>}
        </button>
    );
}

export function MenuDivider() {
    return <div className="nv-menu-divider" role="separator" />;
}
