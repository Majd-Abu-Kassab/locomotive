import { Node, mergeAttributes } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { renderLatexInto } from '@/components/equations/katex';

// Equations: `inlineMath` sits in a line of text, `blockMath` has a line of
// its own. Both keep their LaTeX in `latex` (what's stored, searched and
// counted). Clicking one reopens it in the equation builder.

export interface MathOptions {
    /** Opens the builder for an equation already on the page. */
    onEdit: (pos: number, node: PMNode) => void;
}

/** LaTeX from pasted KaTeX or MathML (a web page, or another app's equation). */
function texFromElement(el: HTMLElement): string | null {
    const ann = el.querySelector('annotation[encoding="application/x-tex"]');
    const tex = ann?.textContent?.trim();
    return tex || null;
}

function mathView(display: boolean, options: MathOptions) {
    return ({ node, getPos, editor }: { node: PMNode; getPos: () => number | undefined; editor: import('@tiptap/core').Editor }) => {
        const dom = document.createElement(display ? 'div' : 'span');
        dom.className = display ? 'nv-math nv-math-block' : 'nv-math nv-math-inline';
        dom.dataset.type = display ? 'block-math' : 'inline-math';
        dom.contentEditable = 'false';
        let current = node;

        const render = () => {
            const latex = String(current.attrs.latex || '');
            dom.dataset.latex = latex;
            dom.title = editor.isEditable ? 'Click to edit the equation' : '';
            if (!latex.trim()) {
                dom.textContent = display ? 'Empty equation' : '□';
                dom.classList.add('eq-empty');
            } else {
                dom.classList.remove('eq-empty');
                renderLatexInto(dom, latex, display);
            }
        };
        render();

        const open = (e: Event) => {
            if (!editor.isEditable) return;
            e.preventDefault();
            e.stopPropagation();
            const pos = getPos();
            if (typeof pos === 'number') options.onEdit(pos, current);
        };
        dom.addEventListener('click', open);

        return {
            dom,
            update(updated: PMNode) {
                if (updated.type !== current.type) return false;
                current = updated;
                render();
                return true;
            },
            selectNode() { dom.classList.add('is-selected'); },
            deselectNode() { dom.classList.remove('is-selected'); },
            // The view handles its own clicks; ProseMirror shouldn't read them as typing.
            stopEvent: (e: Event) => e.type === 'click' || e.type === 'mousedown',
            ignoreMutation: () => true,
            destroy() { dom.removeEventListener('click', open); },
        };
    };
}

export const InlineMath = Node.create<MathOptions>({
    name: 'inlineMath',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    draggable: false,

    addOptions() {
        return { onEdit: () => {} };
    },

    addAttributes() {
        return {
            latex: {
                default: '',
                parseHTML: el => el.getAttribute('data-latex') ?? texFromElement(el) ?? '',
                renderHTML: attrs => ({ 'data-latex': attrs.latex }),
            },
        };
    },

    parseHTML() {
        return [
            { tag: 'span[data-type="inline-math"]' },
            // KaTeX as it appears on web pages (including our own rendered notes).
            { tag: 'span.katex', getAttrs: el => (texFromElement(el as HTMLElement) ? null : false) },
            { tag: 'math', getAttrs: el => ((el as HTMLElement).getAttribute('display') !== 'block' && texFromElement(el as HTMLElement) ? null : false) },
        ];
    },

    renderHTML({ HTMLAttributes, node }) {
        // The LaTeX as text, so pasting into another app keeps the formula.
        return ['span', mergeAttributes({ 'data-type': 'inline-math' }, HTMLAttributes), `$${node.attrs.latex}$`];
    },

    renderText({ node }) {
        return `$${node.attrs.latex}$`;
    },

    addNodeView() {
        return mathView(false, this.options) as never;
    },
});

export const BlockMath = Node.create<MathOptions>({
    name: 'blockMath',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,

    addOptions() {
        return { onEdit: () => {} };
    },

    addAttributes() {
        return {
            latex: {
                default: '',
                parseHTML: el => el.getAttribute('data-latex') ?? texFromElement(el) ?? '',
                renderHTML: attrs => ({ 'data-latex': attrs.latex }),
            },
        };
    },

    parseHTML() {
        return [
            { tag: 'div[data-type="block-math"]' },
            { tag: 'span.katex-display', priority: 60, getAttrs: el => (texFromElement(el as HTMLElement) ? null : false) },
            { tag: 'math[display="block"]', priority: 60, getAttrs: el => (texFromElement(el as HTMLElement) ? null : false) },
        ];
    },

    renderHTML({ HTMLAttributes, node }) {
        return ['div', mergeAttributes({ 'data-type': 'block-math' }, HTMLAttributes), `$$${node.attrs.latex}$$`];
    },

    renderText({ node }) {
        return `$$${node.attrs.latex}$$`;
    },

    addNodeView() {
        return mathView(true, this.options) as never;
    },
});
