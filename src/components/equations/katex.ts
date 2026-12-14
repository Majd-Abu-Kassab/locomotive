import katex from 'katex';
import 'katex/contrib/mhchem';

// KaTeX with the chemistry extension (\ce{H2SO4}). Shared by Notive's
// editor, its PDF export and the equation builder; Memotive can use it too.

const OPTIONS = {
    throwOnError: true,
    // No \href, \url, \htmlClass…: a formula can't carry links or HTML.
    trust: false,
    strict: 'ignore' as const,
    // Stops a formula like \def\a{\a\a}\a from freezing the page.
    maxExpand: 500,
    maxSize: 20,
};

/** Rendered HTML, or null when the LaTeX isn't finished or has a mistake. */
export function latexToHtml(latex: string, displayMode: boolean): string | null {
    try {
        return katex.renderToString(latex, { ...OPTIONS, displayMode });
    } catch {
        return null;
    }
}

/** Renders into an element; on a mistake shows the LaTeX itself, marked. */
export function renderLatexInto(el: HTMLElement, latex: string, displayMode: boolean) {
    try {
        katex.render(latex, el, { ...OPTIONS, displayMode });
        el.classList.remove('eq-error');
    } catch {
        el.textContent = latex;
        el.classList.add('eq-error');
    }
}

/**
 * What's wrong with a formula, in plain words, or null if it renders.
 * Used for the builder's live preview.
 */
export function latexProblem(latex: string): string | null {
    if (!latex.trim()) return 'Type or build an equation.';
    try {
        katex.renderToString(latex, { ...OPTIONS, displayMode: true });
        return null;
    } catch (err) {
        const raw = err instanceof Error ? err.message.replace(/^KaTeX parse error:\s*/, '') : '';
        if (/Expected '}'|Expected group|EOF|end of input/i.test(raw)) return 'Not finished yet: something is still missing, for example a closing } or the part after a ^ or _.';
        if (/\\right|\\left/.test(raw)) return 'Not finished yet: a bracket that grows needs both \\left and \\right.';
        if (/Undefined control sequence/i.test(raw)) {
            const cmd = raw.match(/Undefined control sequence: (\\\S+)/)?.[1];
            return cmd ? `${cmd} isn’t a command KaTeX knows.` : 'One of the commands isn’t one KaTeX knows.';
        }
        if (/\\ce/.test(latex)) return 'The chemical formula isn’t finished.';
        return raw ? `Not quite right: ${raw.slice(0, 120)}` : 'Not quite right yet.';
    }
}

/** Empty {} slots shown as boxes in the preview, so students see where to type. */
export function withSlotBoxes(latex: string): string {
    return latex.replace(/\{\}/g, '{\\square}').replace(/\[\](?=\{)/g, '[\\square]');
}
