'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { latexProblem, latexToHtml, withSlotBoxes } from './katex';
import { EQ_GROUPS, EqTemplate, insideCe, nextSlot } from './templates';
import { SYMBOL_GROUPS } from './symbols';
import './equations.css';

// The equation builder: template buttons with empty slots, a LaTeX box for
// those who know it, and a live preview. Shared, so Memotive can use it later.

export type EqMode = 'inline' | 'block';

interface Props {
    initialLatex?: string;
    initialMode?: EqMode;
    /** Editing an equation already on the page (no switching between inline and block). */
    editing?: boolean;
    /** Opened by typing $: a second $ in the empty box switches to a block equation. */
    openedByDollar?: boolean;
    maxLength?: number;
    onSave: (latex: string, mode: EqMode) => void;
    /** literalDollar: closed with Esc straight after $, so put the $ back as text. */
    onCancel: (literalDollar: boolean) => void;
    onDelete?: () => void;
}

const GREEK_GROUP = { id: 'greek', label: 'Greek', templates: SYMBOL_GROUPS.find(g => g.id === 'greek')!.symbols.map(s => ({ label: s.name, latex: s.latex })) };
const GROUPS: { id: string; label: string; templates: EqTemplate[] }[] = [...EQ_GROUPS, GREEK_GROUP];

function ButtonFace({ latex }: { latex: string }) {
    const html = useMemo(() => latexToHtml(withSlotBoxes(latex), false), [latex]);
    return html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : <span>{latex}</span>;
}

export default function EquationBuilder({ initialLatex = '', initialMode = 'inline', editing, openedByDollar, maxLength = 5000, onSave, onCancel, onDelete }: Props) {
    const [latex, setLatex] = useState(initialLatex);
    const [mode, setMode] = useState<EqMode>(initialMode);
    const [group, setGroup] = useState(initialLatex.includes('\\ce{') ? 'chemistry' : 'structure');
    const boxRef = useRef<HTMLTextAreaElement>(null);
    const touched = useRef(false);

    useEffect(() => {
        const el = boxRef.current;
        if (!el) return;
        el.focus();
        const at = nextSlot(initialLatex, 0);
        const pos = at === -1 ? initialLatex.length : at;
        el.setSelectionRange(pos, pos);
    }, [initialLatex]);

    const problem = latexProblem(latex);
    const preview = useMemo(() => latexToHtml(withSlotBoxes(latex), mode === 'block'), [latex, mode]);
    const hasSlots = /\{\}|\[\](?=\{)/.test(latex);

    const replaceSelection = (text: string, caretInText?: number) => {
        const el = boxRef.current;
        const start = el ? el.selectionStart : latex.length;
        const end = el ? el.selectionEnd : latex.length;
        const next = (latex.slice(0, start) + text + latex.slice(end)).slice(0, maxLength);
        setLatex(next);
        touched.current = true;
        requestAnimationFrame(() => {
            if (!el) return;
            el.focus();
            const slot = nextSlot(next, start);
            const caret = caretInText !== undefined ? start + caretInText : slot !== -1 && slot <= start + text.length ? slot : start + text.length;
            el.setSelectionRange(caret, caret);
        });
    };

    const insertTemplate = (t: EqTemplate) => {
        const el = boxRef.current;
        const at = el ? el.selectionStart : latex.length;
        let text = t.latex;
        // A chemistry piece outside a \ce{…} gets one of its own.
        if (t.chem && !insideCe(latex, at)) text = `\\ce{${text.trim()}}`;
        if (t.block) setMode('block');
        // Keep a space between commands and what follows (\alpha x, not \alphax).
        const before = latex.slice(0, at);
        if (/\\[a-zA-Z]+$/.test(before) && /^[a-zA-Z]/.test(text)) text = ` ${text}`;
        const firstSlot = nextSlot(text, 0);
        replaceSelection(text, firstSlot === -1 ? undefined : firstSlot);
    };

    /** A new line in a block equation, lined up with the one above at its = sign. */
    const addAlignedLine = () => {
        setMode('block');
        let next: string;
        if (latex.includes('\\begin{aligned}')) {
            next = latex.replace(/\s*\\end\{aligned\}/, ' \\\\ &= {} \\end{aligned}');
        } else {
            const body = latex.includes('=') ? latex.replace('=', '&=') : `${latex} &= {}`;
            next = `\\begin{aligned} ${body} \\\\ &= {} \\end{aligned}`;
        }
        next = next.slice(0, maxLength);
        setLatex(next);
        touched.current = true;
        requestAnimationFrame(() => {
            const el = boxRef.current;
            if (!el) return;
            el.focus();
            const slot = next.lastIndexOf('&= {}') + 4;
            el.setSelectionRange(slot, slot);
        });
    };

    const save = () => {
        const clean = latex.trim();
        if (!clean) {
            if (editing && onDelete) onDelete();
            else onCancel(false);
            return;
        }
        onSave(clean, mode);
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            onCancel(!!openedByDollar && !touched.current && latex === '');
            return;
        }
        if (e.key === 'Enter' && e.shiftKey) {
            e.preventDefault();
            addAlignedLine();
            return;
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            save();
            return;
        }
        if (e.key === 'Tab') {
            const el = e.currentTarget;
            const slot = nextSlot(latex, e.shiftKey ? 0 : el.selectionEnd);
            const first = nextSlot(latex, 0);
            const target = slot !== -1 ? slot : first;
            if (target !== -1) {
                e.preventDefault();
                el.setSelectionRange(target, target);
            }
            return;
        }
        // $ in an empty box (straight after typing $) means "equation on its own line".
        if (e.key === '$' && openedByDollar && latex === '' && !touched.current) {
            e.preventDefault();
            setMode('block');
            touched.current = true;
        }
    };

    const active = GROUPS.find(g => g.id === group) ?? GROUPS[0];

    return (
        <div className="modal-overlay eqb-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onCancel(false); }}>
            <div className="eqb" role="dialog" aria-modal="true" aria-label="Equation builder">
                <div className="eqb-head">
                    <h3>{editing ? 'Edit equation' : 'Equation'}</h3>
                    {!editing && (
                        <div className="eqb-mode" role="group" aria-label="Where the equation goes">
                            <button type="button" className={mode === 'inline' ? 'on' : ''} onClick={() => setMode('inline')}>In the line</button>
                            <button type="button" className={mode === 'block' ? 'on' : ''} onClick={() => setMode('block')}>Own line</button>
                        </div>
                    )}
                    <button type="button" className="btn btn-ghost btn-icon" onClick={() => onCancel(false)} aria-label="Close"><X size={18} /></button>
                </div>

                <div className="eqb-tabs" role="tablist">
                    {GROUPS.map(g => (
                        <button key={g.id} type="button" role="tab" aria-selected={g.id === group} className={g.id === group ? 'on' : ''} onClick={() => setGroup(g.id)}>
                            {g.label}
                        </button>
                    ))}
                </div>
                <div className="eqb-templates" role="tabpanel">
                    {active.templates.map(t => (
                        <button key={t.label + t.latex} type="button" className="eqb-tpl" title={t.label} aria-label={t.label} onMouseDown={e => e.preventDefault()} onClick={() => insertTemplate(t)}>
                            <ButtonFace latex={t.preview ?? t.latex} />
                        </button>
                    ))}
                </div>

                <label className="eqb-label" htmlFor="eqb-box">LaTeX <span>Tab jumps to the next empty box · Shift+Enter adds a line lined up at =</span></label>
                <textarea
                    id="eqb-box"
                    ref={boxRef}
                    className="input eqb-box"
                    value={latex}
                    maxLength={maxLength}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    rows={mode === 'block' ? 3 : 2}
                    placeholder={openedByDollar ? 'Type an equation, or $ again for one on its own line. Esc types a plain $.' : 'For example  x^2 + y^2 = r^2  or  \\ce{H2O}'}
                    onChange={e => {
                        // Phone keyboards don't always report the $ key, so catch it here too.
                        if (openedByDollar && !touched.current && latex === '' && e.target.value === '$') {
                            setMode('block');
                            touched.current = true;
                            return;
                        }
                        setLatex(e.target.value);
                        touched.current = true;
                    }}
                    onKeyDown={onKeyDown}
                />

                <div className={`eqb-preview ${mode === 'block' ? 'block' : ''}`} aria-live="polite">
                    {latex.trim() && preview ? (
                        <span dangerouslySetInnerHTML={{ __html: preview }} />
                    ) : (
                        <span className="eqb-hint">{problem}</span>
                    )}
                </div>
                {latex.trim() && problem && preview === null && <p className="eqb-problem">{problem}</p>}
                {hasSlots && <p className="eqb-note">Fill the empty boxes, or they’ll stay as gaps.</p>}

                <div className="eqb-actions">
                    {mode === 'block' && <button type="button" className="btn btn-secondary btn-sm" onClick={addAlignedLine}>Add a line at =</button>}
                    <span style={{ flex: 1 }} />
                    {editing && onDelete && <button type="button" className="btn btn-danger btn-sm" onClick={onDelete}>Remove</button>}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => onCancel(false)}>Cancel</button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={!latex.trim() && !editing}>
                        {editing ? 'Update' : 'Insert'}
                    </button>
                </div>
            </div>
        </div>
    );
}
