import { Extension, type Editor, type Range } from '@tiptap/core';
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { PluginKey } from '@tiptap/pm/state';

// The / menu: type / and pick a block to add.

export type SlashAction = 'equation' | 'equation-block' | 'chemistry' | 'symbol' | 'page-link' | 'link';

export interface SlashItem {
    id: string;
    label: string;
    hint: string;
    keywords: string;
    /** Done straight away, or handed to the page for a dialog. */
    run?: (editor: Editor) => void;
    action?: SlashAction;
}

export const SLASH_ITEMS: SlashItem[] = [
    { id: 'text', label: 'Text', hint: 'Plain paragraph', keywords: 'paragraph normal', run: e => e.chain().focus().setParagraph().run() },
    { id: 'h1', label: 'Heading 1', hint: 'Big heading', keywords: 'title h1 #', run: e => e.chain().focus().setHeading({ level: 1 }).run() },
    { id: 'h2', label: 'Heading 2', hint: 'Medium heading', keywords: 'subtitle h2 ##', run: e => e.chain().focus().setHeading({ level: 2 }).run() },
    { id: 'h3', label: 'Heading 3', hint: 'Small heading', keywords: 'h3 ###', run: e => e.chain().focus().setHeading({ level: 3 }).run() },
    { id: 'bullets', label: 'Bullet list', hint: '- then space', keywords: 'ul unordered points', run: e => e.chain().focus().toggleBulletList().run() },
    { id: 'numbers', label: 'Numbered list', hint: '1. then space', keywords: 'ol ordered steps', run: e => e.chain().focus().toggleOrderedList().run() },
    { id: 'checklist', label: 'Checklist', hint: '[] then space', keywords: 'todo task checkbox', run: e => e.chain().focus().toggleTaskList().run() },
    { id: 'quote', label: 'Quote', hint: '> then space', keywords: 'blockquote citation', run: e => e.chain().focus().toggleBlockquote().run() },
    { id: 'divider', label: 'Divider', hint: 'A line across', keywords: 'hr horizontal rule line separator', run: e => e.chain().focus().setHorizontalRule().run() },
    { id: 'table', label: 'Table', hint: '3 × 3 to start', keywords: 'grid rows columns', run: e => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { id: 'callout-info', label: 'Info box', hint: 'Coloured box', keywords: 'callout note info', run: e => e.chain().focus().setCallout('info').run() },
    { id: 'callout-tip', label: 'Tip box', hint: 'Coloured box', keywords: 'callout hint tip', run: e => e.chain().focus().setCallout('tip').run() },
    { id: 'callout-warning', label: 'Warning box', hint: 'Coloured box', keywords: 'callout caution warning', run: e => e.chain().focus().setCallout('warning').run() },
    { id: 'callout-important', label: 'Important box', hint: 'Coloured box', keywords: 'callout key important exam', run: e => e.chain().focus().setCallout('important').run() },
    { id: 'details', label: 'Collapsible section', hint: 'Opens and closes', keywords: 'toggle details fold accordion hide', run: e => e.chain().focus().setDetails().run() },
    { id: 'equation', label: 'Equation', hint: '$ in the text', keywords: 'math formula latex katex inline', action: 'equation' },
    { id: 'equation-block', label: 'Equation on its own line', hint: '$$', keywords: 'math formula display block latex aligned steps', action: 'equation-block' },
    { id: 'chemistry', label: 'Chemical formula', hint: 'H₂SO₄, reactions', keywords: 'chem chemistry reaction mhchem ce', action: 'chemistry' },
    { id: 'symbol', label: 'Symbol', hint: 'Greek, arrows, math', keywords: 'greek arrow character special', action: 'symbol' },
    { id: 'page-link', label: 'Link to a page', hint: 'Another page here', keywords: 'page internal reference notebook', action: 'page-link' },
    { id: 'link', label: 'Web link', hint: 'Ctrl+K', keywords: 'url website href', action: 'link' },
];

export function filterSlashItems(query: string): SlashItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return SLASH_ITEMS;
    return SLASH_ITEMS.filter(i => i.label.toLowerCase().includes(q) || i.keywords.includes(q));
}

export interface SlashMenuState {
    items: SlashItem[];
    rect: DOMRect | null;
    pick: (item: SlashItem) => void;
}

export interface SlashMenuOptions {
    /** The menu opened, moved or closed (null). */
    onChange: (state: SlashMenuState | null) => void;
    /** Arrow keys and Enter while the menu is open. */
    onKeyDown: (event: KeyboardEvent) => boolean;
    /** An item that needs a dialog. */
    onAction: (action: SlashAction) => void;
}

export const slashKey = new PluginKey('notiveSlash');

export const SlashMenu = Extension.create<SlashMenuOptions>({
    name: 'slashMenu',

    addOptions() {
        return { onChange: () => {}, onKeyDown: () => false, onAction: () => {} };
    },

    addProseMirrorPlugins() {
        const opts = this.options;
        const toState = (p: SuggestionProps<SlashItem, SlashItem>): SlashMenuState => ({
            items: p.items,
            rect: p.clientRect?.() ?? null,
            pick: item => p.command(item),
        });
        return [
            Suggestion<SlashItem, SlashItem>({
                pluginKey: slashKey,
                editor: this.editor,
                char: '/',
                allowSpaces: false,
                // Not in the middle of a word or a fraction like 1/2.
                allowedPrefixes: [' ', ' '],
                items: ({ query }) => filterSlashItems(query),
                allow: ({ state }) => !state.selection.$from.parent.type.spec.code,
                command: ({ editor, range, props }: { editor: Editor; range: Range; props: SlashItem }) => {
                    editor.chain().focus().deleteRange(range).run();
                    if (props.run) props.run(editor);
                    else if (props.action) opts.onAction(props.action);
                },
                render: () => ({
                    onStart: p => opts.onChange(toState(p)),
                    onUpdate: p => opts.onChange(toState(p)),
                    onExit: () => opts.onChange(null),
                    onKeyDown: (p: SuggestionKeyDownProps) => {
                        if (p.event.key === 'Escape') {
                            opts.onChange(null);
                            return false;
                        }
                        return opts.onKeyDown(p.event);
                    },
                }),
            }),
        ];
    },
});
