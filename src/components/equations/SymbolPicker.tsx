'use client';

import { useEffect, useRef, useState } from 'react';
import { SYMBOL_GROUPS, SymbolDef, recentSymbols, rememberSymbol } from './symbols';
import './equations.css';

// A grid of symbols with a "recently used" row. Shared with Memotive later.

interface Props {
    onPick: (sym: SymbolDef) => void;
    onClose: () => void;
}

export default function SymbolPicker({ onPick, onClose }: Props) {
    const [group, setGroup] = useState(SYMBOL_GROUPS[0].id);
    // Only ever shown after a click, so the device's list can be read straight away.
    const [recent] = useState<SymbolDef[]>(() => recentSymbols());
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onDown = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) onClose();
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [onClose]);

    const pick = (s: SymbolDef) => {
        rememberSymbol(s);
        onPick(s);
    };

    const active = SYMBOL_GROUPS.find(g => g.id === group) ?? SYMBOL_GROUPS[0];

    return (
        <div className="sym-picker" ref={ref} role="dialog" aria-label="Symbols">
            {recent.length > 0 && (
                <div className="sym-recent">
                    <span className="sym-caption">Recently used</span>
                    <div className="sym-grid">
                        {recent.map(s => (
                            <button key={s.char} type="button" title={s.name} aria-label={s.name} onMouseDown={e => e.preventDefault()} onClick={() => pick(s)}>{s.char}</button>
                        ))}
                    </div>
                </div>
            )}
            <div className="sym-tabs" role="tablist">
                {SYMBOL_GROUPS.map(g => (
                    <button key={g.id} type="button" role="tab" aria-selected={g.id === group} className={g.id === group ? 'on' : ''} onMouseDown={e => e.preventDefault()} onClick={() => setGroup(g.id)}>
                        {g.label}
                    </button>
                ))}
            </div>
            <div className="sym-grid" role="tabpanel">
                {active.symbols.map(s => (
                    <button key={s.char + s.latex} type="button" title={s.name} aria-label={s.name} onMouseDown={e => e.preventDefault()} onClick={() => pick(s)}>{s.char}</button>
                ))}
            </div>
        </div>
    );
}
