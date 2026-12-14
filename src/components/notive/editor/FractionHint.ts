import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';

// Typing 1/2 then a space offers to make it a stacked fraction. Tab, or a
// click on the offer, accepts; anything else carries on as typed.

export interface FractionOffer {
    from: number;
    to: number;
    num: string;
    den: string;
}

export const fractionKey = new PluginKey<FractionOffer | null>('notiveFraction');

/** The transaction is just one typed space. */
function typedSpace(tr: Transaction): boolean {
    if (tr.steps.length !== 1 || !tr.selection.empty) return false;
    const step = tr.steps[0];
    if (!(step instanceof ReplaceStep) || step.from !== step.to) return false;
    const c = step.slice.content;
    return c.childCount === 1 && !!c.firstChild?.isText && c.firstChild.text === ' ';
}

export function acceptFraction(view: import('@tiptap/pm/view').EditorView): boolean {
    const offer = fractionKey.getState(view.state);
    const type = view.state.schema.nodes.inlineMath;
    if (!offer || !type) return false;
    const node = type.create({ latex: `\\frac{${offer.num}}{${offer.den}}` });
    const tr = view.state.tr.replaceWith(offer.from, offer.to, node).setMeta(fractionKey, null);
    view.dispatch(tr);
    view.focus();
    return true;
}

export const FractionHint = Extension.create({
    name: 'fractionHint',
    priority: 200,

    addKeyboardShortcuts() {
        return {
            Tab: ({ editor }) => (fractionKey.getState(editor.state) ? acceptFraction(editor.view) : false),
            Escape: ({ editor }) => {
                if (!fractionKey.getState(editor.state)) return false;
                editor.view.dispatch(editor.state.tr.setMeta(fractionKey, null));
                return true;
            },
        };
    },

    addProseMirrorPlugins() {
        return [
            new Plugin<FractionOffer | null>({
                key: fractionKey,
                state: {
                    init: () => null,
                    apply(tr, prev, _old, state) {
                        const meta = tr.getMeta(fractionKey);
                        if (meta !== undefined) return meta;
                        if (typedSpace(tr) && state.schema.nodes.inlineMath) {
                            const $pos = state.selection.$from;
                            if ($pos.parent.type.spec.code) return null;
                            const before = $pos.parent.textBetween(Math.max(0, $pos.parentOffset - 16), $pos.parentOffset, undefined, '\ufffc');
                            const m = before.match(/(^|[^\w/.])(\d{1,6})\/(\d{1,6}) $/);
                            if (m) {
                                const len = m[2].length + 1 + m[3].length + 1;
                                const to = $pos.pos - 1;
                                return { from: to - (len - 1), to, num: m[2], den: m[3] };
                            }
                            return null;
                        }
                        if (tr.docChanged || tr.selectionSet) return null;
                        return prev;
                    },
                },
            }),
        ];
    },
});
