import { Node, mergeAttributes } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { CALLOUT_VARIANTS, CalloutVariant } from '@/lib/notive/doc';

// A coloured box for something to remember: info, tip, warning or important.
// The badge at its top switches the kind.

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        callout: {
            setCallout: (variant?: CalloutVariant) => ReturnType;
            setCalloutVariant: (variant: CalloutVariant) => ReturnType;
            unsetCallout: () => ReturnType;
        };
    }
}

export const CALLOUT_LABELS: Record<CalloutVariant, string> = {
    info: 'Info',
    tip: 'Tip',
    warning: 'Warning',
    important: 'Important',
};

const ICONS: Record<CalloutVariant, string> = { info: 'ℹ', tip: '💡', warning: '⚠', important: '❗' };

export const Callout = Node.create({
    name: 'callout',
    group: 'block',
    content: 'block+',
    defining: true,

    addAttributes() {
        return {
            variant: {
                default: 'info',
                parseHTML: el => {
                    const v = el.getAttribute('data-variant');
                    return (CALLOUT_VARIANTS as readonly string[]).includes(v || '') ? v : 'info';
                },
                renderHTML: attrs => ({ 'data-variant': attrs.variant }),
            },
        };
    },

    parseHTML() {
        return [{ tag: 'div[data-type="callout"]' }];
    },

    renderHTML({ HTMLAttributes }) {
        return ['div', mergeAttributes({ 'data-type': 'callout', class: 'nv-callout' }, HTMLAttributes), 0];
    },

    addCommands() {
        return {
            setCallout: (variant = 'info') => ({ commands }) => commands.wrapIn(this.name, { variant }),
            setCalloutVariant: variant => ({ commands }) => commands.updateAttributes(this.name, { variant }),
            unsetCallout: () => ({ commands }) => commands.lift(this.name),
        };
    },

    addNodeView() {
        return ({ node, getPos, editor }) => {
            let current: PMNode = node;
            const dom = document.createElement('div');
            dom.className = 'nv-callout';
            dom.dataset.type = 'callout';
            const badge = document.createElement('button');
            badge.type = 'button';
            badge.className = 'nv-callout-badge';
            badge.contentEditable = 'false';
            const content = document.createElement('div');
            content.className = 'nv-callout-body';
            dom.append(badge, content);

            const render = () => {
                const v = current.attrs.variant as CalloutVariant;
                dom.dataset.variant = v;
                badge.textContent = `${ICONS[v] ?? ''} ${CALLOUT_LABELS[v] ?? ''}`;
                badge.title = editor.isEditable ? 'Change the kind of box' : '';
                badge.disabled = !editor.isEditable;
            };
            render();

            badge.addEventListener('mousedown', e => e.preventDefault());
            badge.addEventListener('click', () => {
                if (!editor.isEditable) return;
                const pos = getPos();
                if (typeof pos !== 'number') return;
                const i = CALLOUT_VARIANTS.indexOf(current.attrs.variant as CalloutVariant);
                const next = CALLOUT_VARIANTS[(i + 1) % CALLOUT_VARIANTS.length];
                editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, variant: next }));
            });

            return {
                dom,
                contentDOM: content,
                update(updated) {
                    if (updated.type !== current.type) return false;
                    current = updated;
                    render();
                    return true;
                },
                stopEvent: e => badge.contains(e.target as globalThis.Node),
                ignoreMutation: m => badge.contains(m.target),
            };
        };
    },
});
