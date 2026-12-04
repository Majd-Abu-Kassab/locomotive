'use client';

import { useState, type DragEvent } from 'react';
import { GripVertical } from 'lucide-react';

/** Where a dragged item would land: before or after the item it's over. */
export interface DropSpot { id: string; after: boolean }

/**
 * Drag-to-reorder with the browser's own drag and drop. Items are dragged by
 * their grip handle (so text fields inside a row still work) and dropped on a
 * row that takes their kind: a topic never lands among courses. Kinds can
 * carry a scope, e.g. `topic:<module id>` keeps topics in their study block.
 *
 * Touch screens don't support this; there the Sort Order fields still work.
 */
export function useDragReorder() {
    const [dragging, setDragging] = useState<{ kind: string; id: string } | null>(null);
    const [spot, setSpot] = useState<DropSpot | null>(null);

    const end = () => { setDragging(null); setSpot(null); };
    const isAfter = (e: DragEvent) => {
        const r = e.currentTarget.getBoundingClientRect();
        return e.clientY > r.top + r.height / 2;
    };

    /**
     * The grip that drags an item. A plain render function, not a component,
     * so re-renders during a drag keep the same element (replacing it would
     * cancel the drag). The picture shown while dragging is the closest
     * [data-drag-item], i.e. the whole row.
     */
    const handle = (kind: string, id: string, label: string) => (
        <span
            draggable
            role="button"
            aria-label={label}
            title="Drag to move"
            className="drag-handle"
            onDragStart={e => {
                e.stopPropagation();
                const row = e.currentTarget.closest('[data-drag-item]');
                if (row) e.dataTransfer.setDragImage(row, 16, 16);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', id);
                setDragging({ kind, id });
            }}
            onDragEnd={end}
        >
            <GripVertical size={14} />
        </span>
    );

    /**
     * Props for a row that takes drops of the given kinds; onDrop gets the
     * dragged item and where it landed (never on itself). Options:
     * `className` is the row's own class, kept alongside the drop line;
     * `into` marks the whole row instead of a line (e.g. a subject heading:
     * "into this subject").
     */
    const target = (
        kinds: string[], id: string,
        onDrop: (dragged: { kind: string; id: string }, spot: DropSpot) => void,
        { className, into }: { className?: string; into?: boolean } = {},
    ) => {
        const takes = !!dragging && kinds.includes(dragging.kind) && dragging.id !== id;
        return {
            'data-drag-item': true,
            className: [
                className,
                takes && spot?.id === id ? (into ? 'drop-into' : spot.after ? 'drop-after' : 'drop-before') : null,
                dragging?.id === id ? 'drag-source' : null,
            ].filter(Boolean).join(' ') || undefined,
            onDragOver: (e: DragEvent) => {
                if (!takes) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
                const after = isAfter(e);
                if (spot?.id !== id || spot.after !== after) setSpot({ id, after });
            },
            onDragLeave: (e: DragEvent) => {
                if (spot?.id === id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setSpot(null);
            },
            onDrop: (e: DragEvent) => {
                if (!takes || !dragging) return;
                e.preventDefault();
                e.stopPropagation();
                const dragged = dragging;
                const after = isAfter(e);
                end();
                onDrop(dragged, { id, after });
            },
        };
    };

    return { dragging, handle, target };
}

/** The list with `id` moved before or after `targetId`; unchanged if either is missing. */
export function moveItem<T extends { id: string }>(list: T[], id: string, targetId: string, after: boolean): T[] {
    const item = list.find(x => x.id === id);
    const rest = list.filter(x => x.id !== id);
    const at = rest.findIndex(x => x.id === targetId);
    if (!item || at === -1) return list;
    rest.splice(after ? at + 1 : at, 0, item);
    return rest;
}
