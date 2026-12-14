'use client';

import { Editor, useEditorState } from '@tiptap/react';
import {
    Undo2, Redo2, Bold, Italic, Underline, Strikethrough, Code, Subscript, Superscript, RemoveFormatting,
    Baseline, Highlighter, List, ListOrdered, ListTodo, IndentIncrease, IndentDecrease, AlignLeft, AlignCenter,
    AlignRight, Pilcrow, Link2, FileText, Sigma, FlaskConical, Omega, Plus, Search, Table2, Quote, Minus,
    ChevronsDownUp, Info, ChevronDown,
} from 'lucide-react';
import { HIGHLIGHT_COLORS, TEXT_COLORS, highlightValue, textColorValue, FONT_VALUES, SIZE_VALUES, FontChoice, SizeChoice } from '@/lib/notive/doc';
import { Menu, MenuItem, MenuDivider } from './Menu';

export type ToolbarAction = 'link' | 'page-link' | 'equation' | 'chemistry' | 'symbol' | 'find';

interface Props {
    editor: Editor;
    onAction: (a: ToolbarAction, anchor?: HTMLElement) => void;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const mod = isMac ? '⌘' : 'Ctrl+';

const COLOR_NAMES: Record<string, string> = {
    red: 'Red', orange: 'Orange', green: 'Green', blue: 'Blue', purple: 'Purple', gray: 'Grey', yellow: 'Yellow', pink: 'Pink',
};

function Btn({ on, title, onClick, children, disabled }: { on?: boolean; title: string; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
    return (
        <button
            type="button"
            className="nv-tb-btn"
            aria-pressed={on}
            title={title}
            aria-label={title}
            disabled={disabled}
            onMouseDown={e => e.preventDefault()}
            onClick={onClick}
        >
            {children}
        </button>
    );
}

export default function Toolbar({ editor, onAction }: Props) {
    const s = useEditorState({
        editor,
        selector: ({ editor: e }) => ({
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            underline: e.isActive('underline'),
            strike: e.isActive('strike'),
            code: e.isActive('code'),
            sub: e.isActive('subscript'),
            sup: e.isActive('superscript'),
            h1: e.isActive('heading', { level: 1 }),
            h2: e.isActive('heading', { level: 2 }),
            h3: e.isActive('heading', { level: 3 }),
            bullet: e.isActive('bulletList'),
            ordered: e.isActive('orderedList'),
            task: e.isActive('taskList'),
            link: e.isActive('link'),
            center: e.isActive({ textAlign: 'center' }),
            right: e.isActive({ textAlign: 'right' }),
            rtl: e.isActive('paragraph', { dir: 'rtl' }) || e.isActive('heading', { dir: 'rtl' }),
            color: (e.getAttributes('textStyle').color as string | undefined) ?? null,
            highlight: (e.getAttributes('highlight').color as string | undefined) ?? null,
            font: (e.getAttributes('textStyle').fontFamily as string | undefined) ?? null,
            size: (e.getAttributes('textStyle').fontSize as string | undefined) ?? null,
            inTable: e.isActive('table'),
            canUndo: e.can().undo(),
            canRedo: e.can().redo(),
        }),
    });

    const chain = () => editor.chain().focus();
    const blockLabel = s.h1 ? 'Heading 1' : s.h2 ? 'Heading 2' : s.h3 ? 'Heading 3' : 'Normal text';
    const fontKey = (Object.keys(FONT_VALUES) as FontChoice[]).find(k => FONT_VALUES[k] === s.font) ?? 'sans';
    const sizeKey = (Object.keys(SIZE_VALUES) as SizeChoice[]).find(k => SIZE_VALUES[k] === s.size) ?? 'normal';
    const FONT_LABEL: Record<FontChoice, string> = { sans: 'Sans', serif: 'Serif', mono: 'Mono' };
    const SIZE_LABEL: Record<SizeChoice, string> = { small: 'Small', normal: 'Normal', large: 'Large' };

    return (
        <div className="nv-toolbar-wrap">
            <div className="nv-toolbar" role="toolbar" aria-label="Formatting">
                <Btn title={`Undo (${mod}Z)`} onClick={() => chain().undo().run()} disabled={!s.canUndo}><Undo2 size={16} /></Btn>
                <Btn title={`Redo (${mod}${isMac ? '⇧Z' : 'Y'})`} onClick={() => chain().redo().run()} disabled={!s.canRedo}><Redo2 size={16} /></Btn>
                <span className="nv-tb-sep" />

                <Menu title="Text style" label={<><span className="nv-tb-text">{blockLabel}</span><ChevronDown size={14} /></>}>
                    {close => (
                        <>
                            <MenuItem active={blockLabel === 'Normal text'} onClick={() => { chain().setParagraph().run(); close(); }}>Normal text</MenuItem>
                            <MenuItem active={s.h1} hint="#" onClick={() => { chain().setHeading({ level: 1 }).run(); close(); }}><span style={{ fontSize: '1.3em', fontWeight: 700 }}>Heading 1</span></MenuItem>
                            <MenuItem active={s.h2} hint="##" onClick={() => { chain().setHeading({ level: 2 }).run(); close(); }}><span style={{ fontSize: '1.15em', fontWeight: 700 }}>Heading 2</span></MenuItem>
                            <MenuItem active={s.h3} hint="###" onClick={() => { chain().setHeading({ level: 3 }).run(); close(); }}><span style={{ fontWeight: 700 }}>Heading 3</span></MenuItem>
                        </>
                    )}
                </Menu>
                <Menu title="Font" label={<><span className="nv-tb-text">{FONT_LABEL[fontKey]}</span><ChevronDown size={14} /></>}>
                    {close => (Object.keys(FONT_VALUES) as FontChoice[]).map(k => (
                        <MenuItem key={k} active={k === fontKey} onClick={() => {
                            const v = FONT_VALUES[k];
                            if (v) chain().setFontFamily(v).run(); else chain().unsetFontFamily().run();
                            close();
                        }}>
                            <span style={{ fontFamily: v(k) }}>{FONT_LABEL[k]}</span>
                        </MenuItem>
                    ))}
                </Menu>
                <Menu title="Size" label={<><span className="nv-tb-text">{SIZE_LABEL[sizeKey]}</span><ChevronDown size={14} /></>}>
                    {close => (Object.keys(SIZE_VALUES) as SizeChoice[]).map(k => (
                        <MenuItem key={k} active={k === sizeKey} onClick={() => {
                            const v = SIZE_VALUES[k];
                            if (v) chain().setFontSize(v).run(); else chain().unsetFontSize().run();
                            close();
                        }}>
                            {SIZE_LABEL[k]}
                        </MenuItem>
                    ))}
                </Menu>
                <span className="nv-tb-sep" />

                <Btn on={s.bold} title={`Bold (${mod}B)`} onClick={() => chain().toggleBold().run()}><Bold size={16} /></Btn>
                <Btn on={s.italic} title={`Italic (${mod}I)`} onClick={() => chain().toggleItalic().run()}><Italic size={16} /></Btn>
                <Btn on={s.underline} title={`Underline (${mod}U)`} onClick={() => chain().toggleUnderline().run()}><Underline size={16} /></Btn>
                <Btn on={s.strike} title="Strikethrough" onClick={() => chain().toggleStrike().run()}><Strikethrough size={16} /></Btn>
                <Btn on={s.code} title="Inline code" onClick={() => chain().toggleCode().run()}><Code size={16} /></Btn>
                <Btn on={s.sub} title="Subscript (H₂O)" onClick={() => chain().toggleSubscript().run()}><Subscript size={16} /></Btn>
                <Btn on={s.sup} title="Superscript (x²)" onClick={() => chain().toggleSuperscript().run()}><Superscript size={16} /></Btn>

                <Menu title="Text colour" pressed={!!s.color} label={<><Baseline size={16} style={s.color ? { color: s.color } : undefined} /><ChevronDown size={12} /></>}>
                    {close => (
                        <div className="nv-swatches">
                            <button type="button" className="nv-swatch none" title="Default colour" aria-label="Default colour" onClick={() => { chain().unsetColor().run(); close(); }}>A</button>
                            {TEXT_COLORS.map(c => (
                                <button key={c} type="button" className={`nv-swatch${s.color === textColorValue(c) ? ' on' : ''}`} title={COLOR_NAMES[c]} aria-label={COLOR_NAMES[c]}
                                    style={{ color: textColorValue(c) }} onClick={() => { chain().setColor(textColorValue(c)).run(); close(); }}>A</button>
                            ))}
                        </div>
                    )}
                </Menu>
                <Menu title="Highlight" pressed={!!s.highlight} label={<><Highlighter size={16} /><ChevronDown size={12} /></>}>
                    {close => (
                        <div className="nv-swatches">
                            <button type="button" className="nv-swatch none" title="No highlight" aria-label="No highlight" onClick={() => { chain().unsetHighlight().run(); close(); }}>∅</button>
                            {HIGHLIGHT_COLORS.map(c => (
                                <button key={c} type="button" className={`nv-swatch${s.highlight === highlightValue(c) ? ' on' : ''}`} title={COLOR_NAMES[c]} aria-label={COLOR_NAMES[c]}
                                    style={{ background: highlightValue(c) }} onClick={() => { chain().setHighlight({ color: highlightValue(c) }).run(); close(); }}>A</button>
                            ))}
                        </div>
                    )}
                </Menu>
                <Btn title="Clear formatting" onClick={() => chain().unsetAllMarks().run()}><RemoveFormatting size={16} /></Btn>
                <span className="nv-tb-sep" />

                <Btn on={s.bullet} title="Bullet list (- then space)" onClick={() => chain().toggleBulletList().run()}><List size={16} /></Btn>
                <Btn on={s.ordered} title="Numbered list (1. then space)" onClick={() => chain().toggleOrderedList().run()}><ListOrdered size={16} /></Btn>
                <Btn on={s.task} title="Checklist ([] then space)" onClick={() => chain().toggleTaskList().run()}><ListTodo size={16} /></Btn>
                <Btn title="Outdent (Shift+Tab)" onClick={() => {
                    if (editor.isActive('listItem')) chain().liftListItem('listItem').run();
                    else if (editor.isActive('taskItem')) chain().liftListItem('taskItem').run();
                    else chain().outdentBlock().run();
                }}><IndentDecrease size={16} /></Btn>
                <Btn title="Indent (Tab)" onClick={() => {
                    if (editor.isActive('listItem')) chain().sinkListItem('listItem').run();
                    else if (editor.isActive('taskItem')) chain().sinkListItem('taskItem').run();
                    else chain().indentBlock().run();
                }}><IndentIncrease size={16} /></Btn>
                <Menu title="Align" label={<>{s.center ? <AlignCenter size={16} /> : s.right ? <AlignRight size={16} /> : <AlignLeft size={16} />}<ChevronDown size={12} /></>}>
                    {close => (
                        <>
                            <MenuItem icon={<AlignLeft size={15} />} active={!s.center && !s.right} onClick={() => { chain().unsetTextAlign().run(); close(); }}>Left</MenuItem>
                            <MenuItem icon={<AlignCenter size={15} />} active={s.center} onClick={() => { chain().setTextAlign('center').run(); close(); }}>Centre</MenuItem>
                            <MenuItem icon={<AlignRight size={15} />} active={s.right} onClick={() => { chain().setTextAlign('right').run(); close(); }}>Right</MenuItem>
                        </>
                    )}
                </Menu>
                <Btn on={s.rtl} title={s.rtl ? 'Left to right' : 'Right to left (Arabic)'} onClick={() => chain().setBlockDir(s.rtl ? null : 'rtl').run()}>
                    <Pilcrow size={16} style={{ transform: s.rtl ? 'scaleX(-1)' : undefined }} />
                </Btn>
                <span className="nv-tb-sep" />

                <Btn on={s.link} title={`Web link (${mod}K)`} onClick={() => onAction('link')}><Link2 size={16} /></Btn>
                <Btn title="Link to another page" onClick={() => onAction('page-link')}><FileText size={16} /></Btn>
                <Btn title="Equation ($)" onClick={() => onAction('equation')}><Sigma size={16} /></Btn>
                <Btn title="Chemical formula" onClick={() => onAction('chemistry')}><FlaskConical size={16} /></Btn>
                <button type="button" className="nv-tb-btn" title="Symbol" aria-label="Symbol" onMouseDown={e => e.preventDefault()} onClick={e => onAction('symbol', e.currentTarget)}><Omega size={16} /></button>
                <Menu title="Insert" label={<><Plus size={16} /><span className="nv-tb-text">Insert</span><ChevronDown size={12} /></>}>
                    {close => (
                        <>
                            <MenuItem icon={<Table2 size={15} />} onClick={() => { chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); close(); }}>Table</MenuItem>
                            <MenuItem icon={<Info size={15} />} onClick={() => { chain().setCallout('info').run(); close(); }}>Info box</MenuItem>
                            <MenuItem icon={<span>💡</span>} onClick={() => { chain().setCallout('tip').run(); close(); }}>Tip box</MenuItem>
                            <MenuItem icon={<span>⚠</span>} onClick={() => { chain().setCallout('warning').run(); close(); }}>Warning box</MenuItem>
                            <MenuItem icon={<span>❗</span>} onClick={() => { chain().setCallout('important').run(); close(); }}>Important box</MenuItem>
                            <MenuItem icon={<Quote size={15} />} hint=">" onClick={() => { chain().toggleBlockquote().run(); close(); }}>Quote</MenuItem>
                            <MenuItem icon={<Minus size={15} />} hint="---" onClick={() => { chain().setHorizontalRule().run(); close(); }}>Divider</MenuItem>
                            <MenuItem icon={<ChevronsDownUp size={15} />} onClick={() => { chain().setDetails().run(); close(); }}>Collapsible section</MenuItem>
                            <MenuDivider />
                            <MenuItem icon={<Sigma size={15} />} hint="$$" onClick={() => { onAction('equation'); close(); }}>Equation</MenuItem>
                        </>
                    )}
                </Menu>
                <span className="nv-tb-sep" />
                <Btn title={`Find in page (${mod}F)`} onClick={() => onAction('find')}><Search size={16} /></Btn>
            </div>

            {s.inTable && (
                <div className="nv-toolbar nv-table-bar" role="toolbar" aria-label="Table">
                    <span className="nv-tb-label">Table</span>
                    <button type="button" className="nv-tb-chip" onMouseDown={e => e.preventDefault()} onClick={() => chain().addRowBefore().run()}>+ Row above</button>
                    <button type="button" className="nv-tb-chip" onMouseDown={e => e.preventDefault()} onClick={() => chain().addRowAfter().run()}>+ Row below</button>
                    <button type="button" className="nv-tb-chip" onMouseDown={e => e.preventDefault()} onClick={() => chain().deleteRow().run()}>− Row</button>
                    <button type="button" className="nv-tb-chip" onMouseDown={e => e.preventDefault()} onClick={() => chain().addColumnBefore().run()}>+ Column left</button>
                    <button type="button" className="nv-tb-chip" onMouseDown={e => e.preventDefault()} onClick={() => chain().addColumnAfter().run()}>+ Column right</button>
                    <button type="button" className="nv-tb-chip" onMouseDown={e => e.preventDefault()} onClick={() => chain().deleteColumn().run()}>− Column</button>
                    <button type="button" className="nv-tb-chip" onMouseDown={e => e.preventDefault()} onClick={() => chain().toggleHeaderRow().run()}>Header row</button>
                    <button type="button" className="nv-tb-chip" onMouseDown={e => e.preventDefault()} onClick={() => chain().mergeOrSplit().run()}>Merge / split</button>
                    <button type="button" className="nv-tb-chip danger" onMouseDown={e => e.preventDefault()} onClick={() => chain().deleteTable().run()}>Delete table</button>
                </div>
            )}
        </div>
    );
}

function v(k: FontChoice): string | undefined {
    return k === 'sans' ? 'var(--font-sans)' : FONT_VALUES[k] ?? undefined;
}
