// Symbols for the picker: the character typed into text, and the LaTeX
// used inside an equation. Shared by the toolbar and the equation builder.

export interface SymbolDef {
    char: string;
    latex: string;
    name: string;
}

export interface SymbolGroup {
    id: string;
    label: string;
    symbols: SymbolDef[];
}

const s = (char: string, latex: string, name: string): SymbolDef => ({ char, latex, name });

export const SYMBOL_GROUPS: SymbolGroup[] = [
    {
        id: 'greek',
        label: 'Greek',
        symbols: [
            s('α', '\\alpha', 'alpha'), s('β', '\\beta', 'beta'), s('γ', '\\gamma', 'gamma'), s('δ', '\\delta', 'delta'),
            s('ε', '\\varepsilon', 'epsilon'), s('ζ', '\\zeta', 'zeta'), s('η', '\\eta', 'eta'), s('θ', '\\theta', 'theta'),
            s('ι', '\\iota', 'iota'), s('κ', '\\kappa', 'kappa'), s('λ', '\\lambda', 'lambda'), s('μ', '\\mu', 'mu'),
            s('ν', '\\nu', 'nu'), s('ξ', '\\xi', 'xi'), s('π', '\\pi', 'pi'), s('ρ', '\\rho', 'rho'),
            s('σ', '\\sigma', 'sigma'), s('τ', '\\tau', 'tau'), s('υ', '\\upsilon', 'upsilon'), s('φ', '\\varphi', 'phi'),
            s('χ', '\\chi', 'chi'), s('ψ', '\\psi', 'psi'), s('ω', '\\omega', 'omega'),
            s('Γ', '\\Gamma', 'Gamma'), s('Δ', '\\Delta', 'Delta'), s('Θ', '\\Theta', 'Theta'), s('Λ', '\\Lambda', 'Lambda'),
            s('Ξ', '\\Xi', 'Xi'), s('Π', '\\Pi', 'Pi'), s('Σ', '\\Sigma', 'Sigma'), s('Φ', '\\Phi', 'Phi'),
            s('Ψ', '\\Psi', 'Psi'), s('Ω', '\\Omega', 'Omega'),
        ],
    },
    {
        id: 'arrows',
        label: 'Arrows',
        symbols: [
            s('→', '\\rightarrow', 'right arrow'), s('←', '\\leftarrow', 'left arrow'), s('↑', '\\uparrow', 'up arrow'),
            s('↓', '\\downarrow', 'down arrow'), s('↔', '\\leftrightarrow', 'both ways'), s('⇒', '\\Rightarrow', 'implies'),
            s('⇐', '\\Leftarrow', 'implied by'), s('⇔', '\\Leftrightarrow', 'if and only if'), s('⇌', '\\rightleftharpoons', 'equilibrium'),
            s('↦', '\\mapsto', 'maps to'), s('⟶', '\\longrightarrow', 'long arrow'), s('↗', '\\nearrow', 'increases'),
            s('↘', '\\searrow', 'decreases'),
        ],
    },
    {
        id: 'math',
        label: 'Math',
        symbols: [
            s('±', '\\pm', 'plus-minus'), s('∓', '\\mp', 'minus-plus'), s('×', '\\times', 'times'), s('÷', '\\div', 'divide'),
            s('·', '\\cdot', 'dot'), s('≠', '\\neq', 'not equal'), s('≈', '\\approx', 'approximately'), s('≡', '\\equiv', 'identical'),
            s('≤', '\\leq', 'less or equal'), s('≥', '\\geq', 'greater or equal'), s('≪', '\\ll', 'much less'), s('≫', '\\gg', 'much greater'),
            s('∝', '\\propto', 'proportional'), s('∞', '\\infty', 'infinity'), s('√', '\\surd', 'root'), s('∑', '\\sum', 'sum'),
            s('∏', '\\prod', 'product'), s('∫', '\\int', 'integral'), s('∂', '\\partial', 'partial'), s('∇', '\\nabla', 'nabla'),
            s('∈', '\\in', 'in'), s('∉', '\\notin', 'not in'), s('⊂', '\\subset', 'subset'), s('⊆', '\\subseteq', 'subset or equal'),
            s('∪', '\\cup', 'union'), s('∩', '\\cap', 'intersection'), s('∅', '\\emptyset', 'empty set'), s('∀', '\\forall', 'for all'),
            s('∃', '\\exists', 'exists'), s('¬', '\\neg', 'not'), s('∧', '\\land', 'and'), s('∨', '\\lor', 'or'),
            s('∴', '\\therefore', 'therefore'), s('∵', '\\because', 'because'), s('∠', '\\angle', 'angle'), s('⊥', '\\perp', 'perpendicular'),
            s('∥', '\\parallel', 'parallel'), s('½', '\\tfrac{1}{2}', 'half'), s('¼', '\\tfrac{1}{4}', 'quarter'), s('¾', '\\tfrac{3}{4}', 'three quarters'),
        ],
    },
    {
        id: 'units',
        label: 'Units',
        symbols: [
            s('°', '^\\circ', 'degree'), s('°C', '^\\circ\\mathrm{C}', 'degrees Celsius'), s('K', '\\mathrm{K}', 'kelvin'),
            s('Ω', '\\Omega', 'ohm'), s('µ', '\\mu', 'micro'), s('Å', '\\text{Å}', 'ångström'), s('′', '^\\prime', 'prime'),
            s('″', '^{\\prime\\prime}', 'double prime'), s('‰', '\\text{‰}', 'per mille'), s('%', '\\%', 'percent'),
            s('ħ', '\\hbar', 'h-bar'), s('ℓ', '\\ell', 'litre'),
        ],
    },
    {
        id: 'scripts',
        label: 'Sub & super',
        symbols: [
            s('⁰', '^{0}', 'superscript 0'), s('¹', '^{1}', 'superscript 1'), s('²', '^{2}', 'squared'), s('³', '^{3}', 'cubed'),
            s('⁴', '^{4}', 'superscript 4'), s('⁵', '^{5}', 'superscript 5'), s('⁶', '^{6}', 'superscript 6'), s('⁷', '^{7}', 'superscript 7'),
            s('⁸', '^{8}', 'superscript 8'), s('⁹', '^{9}', 'superscript 9'), s('⁺', '^{+}', 'superscript plus'), s('⁻', '^{-}', 'superscript minus'),
            s('₀', '_{0}', 'subscript 0'), s('₁', '_{1}', 'subscript 1'), s('₂', '_{2}', 'subscript 2'), s('₃', '_{3}', 'subscript 3'),
            s('₄', '_{4}', 'subscript 4'), s('₅', '_{5}', 'subscript 5'), s('₆', '_{6}', 'subscript 6'), s('₇', '_{7}', 'subscript 7'),
            s('₈', '_{8}', 'subscript 8'), s('₉', '_{9}', 'subscript 9'),
        ],
    },
];

const RECENT_KEY = 'notive:recent-symbols';
const RECENT_MAX = 16;

export function recentSymbols(): SymbolDef[] {
    try {
        const chars = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') as string[];
        const all = new Map(SYMBOL_GROUPS.flatMap(g => g.symbols).map(x => [x.char, x]));
        return chars.map(c => all.get(c)).filter((x): x is SymbolDef => !!x);
    } catch {
        return [];
    }
}

export function rememberSymbol(sym: SymbolDef) {
    try {
        const chars = recentSymbols().map(x => x.char).filter(c => c !== sym.char);
        localStorage.setItem(RECENT_KEY, JSON.stringify([sym.char, ...chars].slice(0, RECENT_MAX)));
    } catch {
        /* storage blocked: no recent row */
    }
}
