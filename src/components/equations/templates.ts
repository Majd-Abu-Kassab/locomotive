// The equation builder's buttons. Each inserts LaTeX with empty {} slots;
// Tab jumps to the next slot. `preview` is what the button shows.

export interface EqTemplate {
    label: string;
    latex: string;
    /** Rendered on the button; defaults to latex with boxes in the slots. */
    preview?: string;
    /** Used inside a \ce{…} chemical formula. Outside one, it's wrapped in \ce{}. */
    chem?: boolean;
    /** Only makes sense as a block of its own (aligned lines). */
    block?: boolean;
}

export interface EqGroup {
    id: string;
    label: string;
    templates: EqTemplate[];
}

export const EQ_GROUPS: EqGroup[] = [
    {
        id: 'structure',
        label: 'Structure',
        templates: [
            { label: 'Fraction', latex: '\\frac{}{}' },
            { label: 'Power', latex: '{}^{}' },
            { label: 'Index', latex: '{}_{}' },
            { label: 'Square root', latex: '\\sqrt{}' },
            { label: 'nth root', latex: '\\sqrt[]{}' },
            { label: 'Brackets that grow', latex: '\\left( {} \\right)' },
            { label: 'Square brackets', latex: '\\left[ {} \\right]' },
            { label: 'Curly brackets', latex: '\\left\\{ {} \\right\\}' },
            { label: 'Absolute value', latex: '\\left| {} \\right|' },
        ],
    },
    {
        id: 'calculus',
        label: 'Calculus & sums',
        templates: [
            { label: 'Sum', latex: '\\sum_{i=1}^{n} {}' },
            { label: 'Product', latex: '\\prod_{i=1}^{n} {}' },
            { label: 'Integral', latex: '\\int {} \\, dx' },
            { label: 'Definite integral', latex: '\\int_{}^{} {} \\, dx' },
            { label: 'Limit', latex: '\\lim_{x \\to {}} {}' },
            { label: 'Derivative', latex: '\\frac{d{}}{dx}' },
            { label: 'Second derivative', latex: '\\frac{d^2{}}{dx^2}' },
            { label: 'Partial derivative', latex: '\\frac{\\partial {}}{\\partial x}' },
        ],
    },
    {
        id: 'physics',
        label: 'Physics',
        templates: [
            { label: 'Vector', latex: '\\vec{}' },
            { label: 'Unit vector', latex: '\\hat{}' },
            { label: 'Degree', latex: '{}^\\circ' },
            { label: '× 10ⁿ', latex: '{} \\times 10^{}' },
            { label: 'Unit', latex: '{}\\,\\mathrm{}' , preview: '5\\,\\mathrm{m}' },
            { label: 'm/s', latex: '\\,\\mathrm{m/s}', preview: '\\mathrm{m/s}' },
            { label: 'm/s²', latex: '\\,\\mathrm{m/s^2}', preview: '\\mathrm{m/s^2}' },
            { label: 'N', latex: '\\,\\mathrm{N}', preview: '\\mathrm{N}' },
            { label: 'J', latex: '\\,\\mathrm{J}', preview: '\\mathrm{J}' },
            { label: 'Ω', latex: '\\,\\Omega', preview: '\\Omega' },
            { label: 'Change (Δ)', latex: '\\Delta {}' },
            { label: 'Approximately', latex: '\\approx' },
        ],
    },
    {
        id: 'math',
        label: 'Math',
        templates: [
            { label: 'Less or equal', latex: '\\leq' },
            { label: 'Greater or equal', latex: '\\geq' },
            { label: 'Not equal', latex: '\\neq' },
            { label: 'Plus-minus', latex: '\\pm' },
            { label: 'Logarithm', latex: '\\log_{}\\left( {} \\right)' },
            { label: 'Natural log', latex: '\\ln\\left( {} \\right)' },
            { label: 'sin', latex: '\\sin\\left( {} \\right)' },
            { label: 'cos', latex: '\\cos\\left( {} \\right)' },
            { label: 'tan', latex: '\\tan\\left( {} \\right)' },
            { label: 'Matrix 2×2', latex: '\\begin{pmatrix} {} & {} \\\\ {} & {} \\end{pmatrix}' },
            { label: 'System of equations', latex: '\\begin{cases} {} \\\\ {} \\end{cases}' },
            { label: 'Infinity', latex: '\\infty' },
        ],
    },
    {
        id: 'chemistry',
        label: 'Chemistry',
        templates: [
            { label: 'Chemical formula', latex: '\\ce{}', preview: '\\ce{H2SO4}' },
            { label: 'Charge', latex: '^{2+}', preview: '\\ce{Ca^2+}', chem: true },
            { label: 'Reaction arrow', latex: ' -> ', preview: '\\ce{->}', chem: true },
            { label: 'Equilibrium', latex: ' <=> ', preview: '\\ce{<=>}', chem: true },
            { label: 'Conditions above arrow', latex: ' ->[{}] ', preview: '\\ce{->[\\Delta]}', chem: true },
            { label: 'Solid (s)', latex: '(s)', preview: '\\ce{(s)}', chem: true },
            { label: 'Liquid (l)', latex: '(l)', preview: '\\ce{(l)}', chem: true },
            { label: 'Gas (g)', latex: '(g)', preview: '\\ce{(g)}', chem: true },
            { label: 'Dissolved (aq)', latex: '(aq)', preview: '\\ce{(aq)}', chem: true },
            { label: 'Gas given off ↑', latex: ' ^ ', preview: '\\ce{CO2 ^}', chem: true },
            { label: 'Example reaction', latex: '\\ce{2H2 + O2 -> 2H2O}' },
        ],
    },
    {
        id: 'steps',
        label: 'Steps',
        templates: [
            { label: 'Lines aligned at =', latex: '\\begin{aligned} {} &= {} \\\\ &= {} \\end{aligned}', preview: '\\begin{aligned} a &= b \\\\ &= c \\end{aligned}', block: true },
        ],
    },
];

/** True when the cursor at `pos` is inside an unclosed \ce{…}. */
export function insideCe(latex: string, pos: number): boolean {
    const before = latex.slice(0, pos);
    const start = before.lastIndexOf('\\ce{');
    if (start === -1) return false;
    let depth = 0;
    for (let i = start + 3; i < before.length; i++) {
        if (before[i] === '{') depth++;
        else if (before[i] === '}') {
            depth--;
            if (depth === 0) return false;
        }
    }
    return depth > 0;
}

/** Index just inside the next empty {} or [] slot after `from`, or -1. */
export function nextSlot(latex: string, from: number): number {
    const re = /\{\}|\[\](?=\{)/g;
    re.lastIndex = from;
    const m = re.exec(latex);
    return m ? m.index + 1 : -1;
}
