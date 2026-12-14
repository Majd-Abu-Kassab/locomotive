import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Fragment, Node as PMNode, Slice } from '@tiptap/pm/model';
import { charLength, sliceChars } from '@/lib/notive/doc';

// The character limit, counted the way the database counts (doc.ts:
// docText): text, equations by their LaTeX, one per line break. At the
// limit, typing stops; a paste that's too long keeps its first part.

const LINE_BLOCKS = new Set(['paragraph', 'heading', 'detailsSummary', 'blockMath', 'horizontalRule']);

/** Characters in the page body, as the database counts them. */
export function pmChars(doc: PMNode): number {
    let n = 0;
    let first = true;
    doc.descendants(node => {
        if (node.isText) {
            n += charLength(node.text || '');
            return false;
        }
        const t = node.type.name;
        if (t === 'inlineMath') {
            n += charLength(String(node.attrs.latex || ''));
            return false;
        }
        if (t === 'hardBreak') {
            n += 1;
            return false;
        }
        if (LINE_BLOCKS.has(t)) {
            if (!first) n += 1;
            first = false;
            if (t === 'blockMath') n += charLength(String(node.attrs.latex || ''));
        }
        return true;
    });
    return n;
}

/** Characters a pasted piece adds, counting every line it starts (so a little more than it may end up using). */
function fragmentChars(f: Fragment): number {
    let n = 0;
    f.descendants(node => {
        if (node.isText) n += charLength(node.text || '');
        else if (node.type.name === 'inlineMath' || node.type.name === 'blockMath') n += charLength(String(node.attrs.latex || '')) + (node.type.name === 'blockMath' ? 1 : 0);
        else if (node.type.name === 'hardBreak' || LINE_BLOCKS.has(node.type.name)) n += 1;
        return true;
    });
    return n;
}

/** The first part of `f` that fits in `budget` characters. */
function cutFragment(f: Fragment, budget: { left: number }): Fragment {
    const out: PMNode[] = [];
    for (let i = 0; i < f.childCount && budget.left > 0; i++) {
        const node = f.child(i);
        if (node.isText) {
            const text = node.text || '';
            const len = charLength(text);
            if (len <= budget.left) {
                out.push(node);
                budget.left -= len;
            } else {
                out.push(node.type.schema.text(sliceChars(text, budget.left), node.marks));
                budget.left = 0;
            }
            continue;
        }
        const t = node.type.name;
        if (t === 'inlineMath' || t === 'blockMath') {
            const len = charLength(String(node.attrs.latex || '')) + 1;
            if (len > budget.left) {
                budget.left = 0;
                break;
            }
            out.push(node);
            budget.left -= len;
            continue;
        }
        if (t === 'hardBreak' || node.isLeaf) {
            out.push(node);
            budget.left -= 1;
            continue;
        }
        if (LINE_BLOCKS.has(t)) budget.left -= 1;
        if (budget.left < 0) break;
        const inner = cutFragment(node.content, budget);
        const copy = node.type.createAndFill(node.attrs, inner, node.marks);
        if (copy) out.push(copy);
    }
    return Fragment.fromArray(out);
}

/** How deep a slice of `f` can be open at one end. */
function openDepth(f: Fragment, start: boolean): number {
    let d = 0;
    let cur = start ? f.firstChild : f.lastChild;
    while (cur && !cur.isLeaf && !cur.isText) {
        d++;
        cur = start ? cur.firstChild : cur.lastChild;
    }
    return d;
}

export interface CharLimitOptions {
    /** Characters the body may use (the limit minus the title), or null for no limit. */
    getBudget: () => number | null;
    /** Typing was stopped at the limit. */
    onBlocked: () => void;
    /** A paste was cut to fit. */
    onTruncated: () => void;
}

export const charLimitKey = new PluginKey('notiveCharLimit');

export const CharLimit = Extension.create<CharLimitOptions>({
    name: 'charLimit',

    addOptions() {
        return { getBudget: () => null, onBlocked: () => {}, onTruncated: () => {} };
    },

    addProseMirrorPlugins() {
        const opts = this.options;
        return [
            new Plugin({
                key: charLimitKey,
                filterTransaction(tr, state) {
                    if (!tr.docChanged || tr.getMeta('notive-load')) return true;
                    const budget = opts.getBudget();
                    if (budget === null) return true;
                    const after = pmChars(tr.doc);
                    if (after <= budget) return true;
                    // Already over (say, a longer title): deleting is still fine.
                    if (after <= pmChars(state.doc)) return true;
                    opts.onBlocked();
                    return false;
                },
                props: {
                    // A phone keyboard or autocorrect can put in a whole word at once:
                    // the part that fits goes in, rather than none of it.
                    handleTextInput(view, from, to, text) {
                        const budget = opts.getBudget();
                        if (budget === null) return false;
                        const { state } = view;
                        const replaced = from === to ? 0 : fragmentChars(state.doc.slice(from, to).content);
                        const room = budget - pmChars(state.doc) + replaced;
                        const len = charLength(text);
                        if (len <= room || room <= 0) return false;
                        view.dispatch(state.tr.insertText(sliceChars(text, room), from, to));
                        opts.onBlocked();
                        return true;
                    },
                    transformPasted(slice, view) {
                        const budget = opts.getBudget();
                        if (budget === null) return slice;
                        const { state } = view;
                        const used = pmChars(state.doc);
                        // What the paste replaces is given back.
                        const { from, to } = state.selection;
                        const replaced = from === to ? 0 : fragmentChars(state.doc.slice(from, to).content);
                        const room = Math.max(0, budget - used + replaced);
                        if (fragmentChars(slice.content) <= room) return slice;
                        opts.onTruncated();
                        const cut = cutFragment(slice.content, { left: room });
                        return new Slice(cut, Math.min(slice.openStart, openDepth(cut, true)), Math.min(slice.openEnd, openDepth(cut, false)));
                    },
                },
            }),
        ];
    },
});
