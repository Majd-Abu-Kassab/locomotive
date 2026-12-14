// Pasting from Word, Google Docs or a web page keeps headings, lists, bold
// (and italic, underline, links, quotes, sub/superscript) and tables, and
// drops everything else: colours, fonts, pictures, scripts, layout.

const DROP = 'script, style, meta, link, title, head, img, picture, svg, video, audio, iframe, object, embed, canvas, form, input, button, select, textarea, noscript, template, map, area, source, track, base';

// Attributes the editor reads back; everything else goes.
const KEEP_ATTRS: Record<string, string[]> = {
    a: ['href', 'title'],
    td: ['colspan', 'rowspan', 'data-colwidth'],
    th: ['colspan', 'rowspan', 'data-colwidth'],
    ol: ['start', 'type'],
    details: ['open'],
    annotation: ['encoding'],
    math: ['display'],
};
const KEEP_EVERYWHERE = ['dir', 'data-type', 'data-latex', 'data-variant', 'data-checked', 'data-indent', 'data-color', 'data-pm-slice'];

/** Our own styles (colour tokens etc.) survive a copy inside the notebook; nothing else does. */
function keepOwnStyle(style: string): string {
    return style
        .split(';')
        .map(d => d.trim())
        .filter(d => /^[a-z-]+\s*:\s*var\(--nv-[a-z-]+\)$/i.test(d))
        .join('; ');
}

function wrapChildren(el: Element, tag: string) {
    const doc = el.ownerDocument;
    const w = doc.createElement(tag);
    while (el.firstChild) w.appendChild(el.firstChild);
    el.appendChild(w);
}

function unwrap(el: Element) {
    const parent = el.parentNode;
    if (!parent) return;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
}

function rename(el: Element, tag: string): Element {
    const doc = el.ownerDocument;
    const n = doc.createElement(tag);
    for (const a of Array.from(el.attributes)) n.setAttribute(a.name, a.value);
    while (el.firstChild) n.appendChild(el.firstChild);
    el.replaceWith(n);
    return n;
}

/** Bold, italic etc. that Word and Docs write as styles become real tags. */
function stylesToTags(root: Element) {
    for (const el of Array.from(root.querySelectorAll('span, font, b, strong, i, em'))) {
        const st = (el as HTMLElement).style;
        if (!st) continue;
        const weight = st.fontWeight;
        const tag = el.tagName.toLowerCase();
        // Google Docs wraps everything in <b style="font-weight:normal">.
        if ((tag === 'b' || tag === 'strong') && (weight === 'normal' || weight === '400')) {
            unwrap(el);
            continue;
        }
        if (tag === 'span' || tag === 'font') {
            if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600) wrapChildren(el, 'strong');
            if (st.fontStyle === 'italic') wrapChildren(el, 'em');
            const deco = `${st.textDecoration} ${st.textDecorationLine}`;
            if (/underline/.test(deco)) wrapChildren(el, 'u');
            if (/line-through/.test(deco)) wrapChildren(el, 's');
            if (st.verticalAlign === 'super') wrapChildren(el, 'sup');
            if (st.verticalAlign === 'sub') wrapChildren(el, 'sub');
        }
    }
}

/** Word writes lists as paragraphs with mso-list styles; turn them back into lists. */
function wordLists(root: Element) {
    const doc = root.ownerDocument;
    const paras = Array.from(root.querySelectorAll('p')).filter(p => /mso-list:\s*l\d+\s+level\d+/i.test(p.getAttribute('style') || ''));
    let stack: { list: Element; level: number }[] = [];
    let lastPara: Element | null = null;
    for (const p of paras) {
        const level = Number((p.getAttribute('style') || '').match(/level(\d+)/i)?.[1] || 1);
        // The bullet or number Word puts in front, in a span marked mso-list:Ignore.
        const marker = Array.from(p.querySelectorAll('span')).find(s => /mso-list:\s*ignore/i.test(s.getAttribute('style') || ''));
        const markerText = (marker?.textContent || '').trim();
        const ordered = /^[(]?[0-9a-zA-Z]{1,4}[.)]/.test(markerText);
        marker?.remove();
        // A paragraph that doesn't directly follow the last list item starts a new list.
        const continues = lastPara && lastPara.nextElementSibling === p && stack.length;
        if (!continues) stack = [];
        while (stack.length && stack[stack.length - 1].level > level) stack.pop();
        let top = stack[stack.length - 1];
        if (!top || top.level < level) {
            const list = doc.createElement(ordered ? 'ol' : 'ul');
            if (top) {
                const lastLi = top.list.lastElementChild || top.list.appendChild(doc.createElement('li'));
                lastLi.appendChild(list);
            } else {
                p.before(list);
            }
            top = { list, level };
            stack.push(top);
        }
        const li = doc.createElement('li');
        const para = doc.createElement('p');
        while (p.firstChild) para.appendChild(p.firstChild);
        li.appendChild(para);
        top.list.appendChild(li);
        lastPara = p;
        // Keep the place so the next paragraph can tell it follows on; removed below.
        p.setAttribute('data-nv-was-list', '');
    }
    for (const p of Array.from(root.querySelectorAll('p[data-nv-was-list]'))) p.remove();
}

function cleanTree(root: Element) {
    for (const el of Array.from(root.querySelectorAll(DROP))) el.remove();
    // Comments (Word puts conditional ones everywhere).
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    const comments: Node[] = [];
    while (walker.nextNode()) comments.push(walker.currentNode);
    comments.forEach(c => c.parentNode?.removeChild(c));

    for (const el of Array.from(root.querySelectorAll('b[id^="docs-internal-guid"]'))) unwrap(el);
    stylesToTags(root);
    wordLists(root);

    // Word's "Title" style and h4–h6 become the smallest heading we have.
    for (const el of Array.from(root.querySelectorAll('p.MsoTitle'))) rename(el, 'h1');
    for (const el of Array.from(root.querySelectorAll('h4, h5, h6'))) rename(el, 'h3');
    // Code blocks keep their lines as plain paragraphs.
    for (const el of Array.from(root.querySelectorAll('pre'))) {
        const lines = (el.textContent || '').replace(/\n$/, '').split('\n');
        const frag = root.ownerDocument.createDocumentFragment();
        for (const line of lines) {
            const p = root.ownerDocument.createElement('p');
            p.textContent = line;
            frag.appendChild(p);
        }
        el.replaceWith(frag);
    }

    for (const el of Array.from(root.querySelectorAll('*'))) {
        const tag = el.tagName.toLowerCase();
        const keep = KEEP_ATTRS[tag] || [];
        for (const a of Array.from(el.attributes)) {
            const name = a.name.toLowerCase();
            if (name === 'style') {
                const own = keepOwnStyle(a.value);
                if (own) el.setAttribute('style', own);
                else el.removeAttribute('style');
            } else if (name === 'class') {
                // KaTeX's classes are how a pasted formula is recognised.
                const katex = a.value.split(/\s+/).filter(c => c === 'katex' || c === 'katex-display');
                if (katex.length) el.setAttribute('class', katex.join(' '));
                else el.removeAttribute('class');
            } else if (name === 'data-color') {
                if (!/^var\(--nv-hl-[a-z]+\)$/.test(a.value)) el.removeAttribute(name);
            } else if (!keep.includes(name) && !KEEP_EVERYWHERE.includes(name)) {
                el.removeAttribute(a.name);
            }
        }
        if (tag === 'a') {
            const href = el.getAttribute('href') || '';
            if (!/^(https?:\/\/|mailto:)/i.test(href) && !/^\/notive\?page=[0-9a-f-]{36}$/.test(href)) unwrap(el);
        }
    }
}

export interface PasteInfo {
    droppedPictures: boolean;
}

/** Cleans pasted HTML before the editor reads it. */
export function cleanPastedHtml(html: string, info?: PasteInfo): string {
    if (typeof DOMParser === 'undefined') return html;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (info) info.droppedPictures = !!doc.body.querySelector('img, picture, svg:not(.katex svg)');
    cleanTree(doc.body);
    return doc.body.innerHTML;
}

/**
 * Plain text with $…$ or $$…$$ (from Memotive, say) as HTML the editor turns
 * into equations; null when there are none.
 */
export function plainTextWithMath(text: string): string | null {
    if (!/\$[^$\n]+\$/.test(text)) return null;
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    return lines
        .map(line => {
            const block = line.trim().match(/^\$\$([^$]+)\$\$$/);
            if (block) return `<div data-type="block-math" data-latex="${esc(block[1].trim())}"></div>`;
            const parts: string[] = [];
            let last = 0;
            const re = /\$\$([^$\n]+)\$\$|\$([^$\n]+)\$/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(line))) {
                parts.push(esc(line.slice(last, m.index)));
                parts.push(`<span data-type="inline-math" data-latex="${esc((m[1] ?? m[2]).trim())}"></span>`);
                last = m.index + m[0].length;
            }
            parts.push(esc(line.slice(last)));
            return `<p>${parts.join('')}</p>`;
        })
        .join('');
}
