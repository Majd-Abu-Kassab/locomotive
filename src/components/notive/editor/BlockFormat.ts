import { Extension, textInputRule } from '@tiptap/core';
import type { EditorState, Transaction } from '@tiptap/pm/state';

// Per-paragraph text direction (for Arabic), indent and outdent, Tab in
// lists, and the typed shortcuts that become symbols.

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        blockFormat: {
            setBlockDir: (dir: 'rtl' | 'ltr' | null) => ReturnType;
            indentBlock: () => ReturnType;
            outdentBlock: () => ReturnType;
        };
    }
}

const TYPES = ['paragraph', 'heading'];
const MAX_INDENT = 8;

function changeIndent(state: EditorState, tr: Transaction, delta: number): boolean {
    const { from, to } = state.selection;
    let changed = false;
    state.doc.nodesBetween(from, to, (node, pos) => {
        if (!TYPES.includes(node.type.name)) return true;
        const cur = Number(node.attrs.indent) || 0;
        const next = Math.max(0, Math.min(MAX_INDENT, cur + delta));
        if (next !== cur) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: next });
            changed = true;
        }
        return false;
    });
    return changed;
}

function inside(state: EditorState, names: string[]): boolean {
    const { $from } = state.selection;
    for (let d = $from.depth; d > 0; d--) if (names.includes($from.node(d).type.name)) return true;
    return false;
}

export const BlockFormat = Extension.create({
    name: 'blockFormat',
    // After the list and table keys, so Tab nests a list item or moves to the next cell first.
    priority: 50,

    addGlobalAttributes() {
        return [{
            types: TYPES,
            attributes: {
                dir: {
                    default: null,
                    parseHTML: el => {
                        const d = el.getAttribute('dir');
                        return d === 'rtl' || d === 'ltr' ? d : null;
                    },
                    renderHTML: attrs => (attrs.dir ? { dir: attrs.dir } : {}),
                },
                indent: {
                    default: 0,
                    parseHTML: el => {
                        const n = Number(el.getAttribute('data-indent'));
                        return Number.isInteger(n) && n > 0 && n <= MAX_INDENT ? n : 0;
                    },
                    renderHTML: attrs => (attrs.indent ? { 'data-indent': attrs.indent } : {}),
                },
            },
        }];
    },

    addCommands() {
        return {
            setBlockDir: dir => ({ state, tr, dispatch }) => {
                const { from, to } = state.selection;
                state.doc.nodesBetween(from, to, (node, pos) => {
                    if (!TYPES.includes(node.type.name)) return true;
                    if (dispatch) tr.setNodeMarkup(pos, undefined, { ...node.attrs, dir });
                    return false;
                });
                return true;
            },
            indentBlock: () => ({ state, tr }) => changeIndent(state, tr, 1),
            outdentBlock: () => ({ state, tr }) => changeIndent(state, tr, -1),
        };
    },

    addKeyboardShortcuts() {
        return {
            Tab: ({ editor }) => {
                // A list item that can't go deeper stays put rather than the cursor leaving the page.
                if (inside(editor.state, ['listItem', 'taskItem'])) return true;
                if (inside(editor.state, ['table'])) return false;
                editor.commands.indentBlock();
                return true;
            },
            'Shift-Tab': ({ editor }) => {
                if (inside(editor.state, ['listItem', 'taskItem', 'table'])) return inside(editor.state, ['listItem', 'taskItem']);
                editor.commands.outdentBlock();
                return true;
            },
        };
    },

    addInputRules() {
        // Typed shortcuts. Backspace straight after one turns it back.
        // <=> is the equilibrium arrow: by the time > is typed, <= is already ≤.
        return [
            textInputRule({ find: /≤>$/, replace: '⇌' }),
            textInputRule({ find: /->$/, replace: '→' }),
            textInputRule({ find: /\+-$/, replace: '±' }),
            textInputRule({ find: /!=$/, replace: '≠' }),
            textInputRule({ find: /<=$/, replace: '≤' }),
            textInputRule({ find: />=$/, replace: '≥' }),
        ];
    },
});
