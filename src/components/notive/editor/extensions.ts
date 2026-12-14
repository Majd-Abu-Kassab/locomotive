import type { AnyExtension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import { Details, DetailsSummary, DetailsContent } from '@tiptap/extension-details';
import { TextStyle, Color, FontFamily, FontSize } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { Placeholder } from '@tiptap/extensions';
import { WEB_LINK, PAGE_LINK } from '@/lib/notive/doc';
import { InlineMath, BlockMath } from './MathNodes';
import { Callout } from './Callout';
import { BlockFormat } from './BlockFormat';
import { CharLimit, type CharLimitOptions } from './CharLimit';
import { FindInPage } from './FindInPage';
import { FractionHint } from './FractionHint';
import { SlashMenu, type SlashMenuOptions } from './SlashMenu';

export interface EditorHooks {
    onEditMath: (pos: number, node: PMNode) => void;
    limit?: CharLimitOptions;
    slash?: SlashMenuOptions;
    placeholder?: string;
}

/** The editor's building blocks. The list must match NODE_TYPES and MARK_TYPES in doc.ts. */
export function notiveExtensions(hooks: EditorHooks): AnyExtension[] {
    const list: AnyExtension[] = [
        StarterKit.configure({
            heading: { levels: [1, 2, 3] },
            codeBlock: false,
            link: {
                openOnClick: false,
                autolink: true,
                linkOnPaste: true,
                defaultProtocol: 'https',
                HTMLAttributes: { class: null, rel: 'noopener noreferrer nofollow', target: null },
                isAllowedUri: url => WEB_LINK.test(url) || PAGE_LINK.test(url),
                shouldAutoLink: url => WEB_LINK.test(url) || /^www\./i.test(url),
            },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Table.configure({ resizable: true, lastColumnResizable: false, allowTableNodeSelection: true }),
        TableRow,
        TableHeader,
        TableCell,
        Details.configure({ persist: true, HTMLAttributes: { class: 'nv-details' } }),
        DetailsSummary,
        DetailsContent,
        TextStyle,
        Color,
        FontFamily,
        FontSize,
        Highlight.configure({ multicolor: true }),
        TextAlign.configure({ types: ['heading', 'paragraph'], alignments: ['left', 'center', 'right'], defaultAlignment: null }),
        Subscript,
        Superscript,
        InlineMath.configure({ onEdit: hooks.onEditMath }),
        BlockMath.configure({ onEdit: hooks.onEditMath }),
        Callout,
        BlockFormat,
        FindInPage,
        FractionHint,
        Placeholder.configure({
            placeholder: ({ node, editor }) => {
                if (node.type.name === 'detailsSummary') return 'Section title';
                // Only the first, empty line of an empty page.
                return editor.isEmpty ? (hooks.placeholder ?? 'Start writing, or type / for headings, tables, equations…') : '';
            },
            includeChildren: true,
        }),
    ];
    if (hooks.limit) list.push(CharLimit.configure(hooks.limit));
    if (hooks.slash) list.push(SlashMenu.configure(hooks.slash));
    return list;
}

/** The same blocks, for showing a page without editing it (history, print). */
export function readOnlyExtensions(): AnyExtension[] {
    return notiveExtensions({ onEditMath: () => {} });
}
