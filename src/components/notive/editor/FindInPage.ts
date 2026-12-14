import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';

// Find in page: highlights every match and steps through them.

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        findInPage: {
            setFindQuery: (query: string) => ReturnType;
            findNext: () => ReturnType;
            findPrevious: () => ReturnType;
            clearFind: () => ReturnType;
        };
    }
}

interface FindState {
    query: string;
    matches: { from: number; to: number }[];
    current: number;
    decorations: DecorationSet;
}

export const findKey = new PluginKey<FindState>('notiveFind');

function findMatches(doc: PMNode, query: string): { from: number; to: number }[] {
    const out: { from: number; to: number }[] = [];
    const q = query.toLocaleLowerCase();
    if (!q) return out;
    doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        // The block's text, with one placeholder per equation so positions line up.
        let text = '';
        const offsets: number[] = [];
        node.forEach((child, offset) => {
            if (child.isText) {
                for (let i = 0; i < child.text!.length; i++) offsets.push(pos + 1 + offset + i);
                text += child.text;
            } else {
                offsets.push(pos + 1 + offset);
                text += '￼';
            }
        });
        const lower = text.toLocaleLowerCase();
        let i = lower.indexOf(q);
        while (i !== -1 && out.length < 1000) {
            out.push({ from: offsets[i], to: offsets[i + q.length - 1] + 1 });
            i = lower.indexOf(q, i + Math.max(1, q.length));
        }
        return false;
    });
    return out;
}

function build(doc: PMNode, query: string, current: number): FindState {
    const matches = findMatches(doc, query);
    const cur = matches.length ? Math.min(Math.max(current, 0), matches.length - 1) : -1;
    const decorations = DecorationSet.create(
        doc,
        matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === cur ? 'nv-find-match nv-find-current' : 'nv-find-match' })),
    );
    return { query, matches, current: cur, decorations };
}

export function getFindState(state: import('@tiptap/pm/state').EditorState): FindState | undefined {
    return findKey.getState(state);
}

export const FindInPage = Extension.create({
    name: 'findInPage',

    addCommands() {
        const go = (step: number) => ({ state, tr, dispatch }: { state: import('@tiptap/pm/state').EditorState; tr: import('@tiptap/pm/state').Transaction; dispatch?: (tr: import('@tiptap/pm/state').Transaction) => void }) => {
            const f = findKey.getState(state);
            if (!f || !f.matches.length) return false;
            const next = (f.current + step + f.matches.length) % f.matches.length;
            if (dispatch) {
                const m = f.matches[next];
                tr.setMeta(findKey, { current: next });
                tr.setSelection(TextSelection.create(tr.doc, m.from, m.to));
                tr.scrollIntoView();
            }
            return true;
        };
        return {
            setFindQuery: query => ({ tr, dispatch }) => {
                if (dispatch) tr.setMeta(findKey, { query, current: 0 });
                return true;
            },
            findNext: () => go(1),
            findPrevious: () => go(-1),
            clearFind: () => ({ tr, dispatch }) => {
                if (dispatch) tr.setMeta(findKey, { query: '', current: 0 });
                return true;
            },
        };
    },

    addProseMirrorPlugins() {
        return [
            new Plugin<FindState>({
                key: findKey,
                state: {
                    init: () => ({ query: '', matches: [], current: -1, decorations: DecorationSet.empty }),
                    apply(tr, prev) {
                        const meta = tr.getMeta(findKey) as { query?: string; current?: number } | undefined;
                        if (meta) return build(tr.doc, meta.query ?? prev.query, meta.current ?? prev.current);
                        if (tr.docChanged && prev.query) return build(tr.doc, prev.query, prev.current);
                        return prev;
                    },
                },
                props: {
                    decorations(state) {
                        return findKey.getState(state)?.decorations;
                    },
                },
            }),
        ];
    },
});
