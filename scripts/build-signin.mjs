// Builds the login screen from the client's sign-in widget
// (locomotive-signin-widget.html, made for embedding on a site):
//   public/embed/signin/signin.js       the widget, adapted (see below)
//   public/embed/signin/locohand.woff2  its handwriting font, from the file
//   public/embed/signin/logo.webp       its logo, from the file
//
// The widget draws the whole screen into its own shadow root and doesn't sign
// anyone in itself: it fires a "locomotive:login" event ({ email, password,
// remember }) or "locomotive:google", and exposes window.LocomotiveLogin
// (error(), reset(), root) for the page to report back. src/app/login/page.tsx
// connects those to the platform's sign-in.
//
// Changes made here, nothing else (the design, text and behaviour are as sent):
//   - it mounts where the login page asks (window.LocoSignin.mount(element))
//     instead of looking for #loco-signin when the script loads, so it works
//     every time the page is opened inside the app
//   - "Create a free account" goes to /register (the platform's sign-up page)
//   - the font and logo are separate files instead of being inside the script
//   - an "info" look for the message box, for notices such as "signed out
//     after inactivity" (the widget only had the error look)
//   - a dark theme, used when the app is in dark mode (data-theme="dark" on
//     the element the page mounts it in), and a light/dark switch button that
//     fires "locomotive:theme"
//   - the "IMAT 2026 results" block (1 in 6, score bands), the "our courses"
//     cards and the Thresholds and Study plan links are left out, at the
//     client's request
//
// Usage (re-run when the client sends a new version):
//   node scripts/build-signin.mjs "<path to locomotive-signin-widget.html>"
// Every edit must match the expected number of times, so a changed source
// fails loudly instead of being half-adapted.

import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2];
if (!src) {
    console.error('Usage: node scripts/build-signin.mjs <locomotive-signin-widget.html>');
    process.exit(1);
}
const html = fs.readFileSync(src, 'utf8');
const outDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'public', 'embed', 'signin');

// ---------- Split the file into its two scripts ----------
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
if (scripts.length !== 2) throw new Error(`expected 2 <script> blocks, found ${scripts.length}`);
const [warmups, widgetSrc] = scripts;
if (!warmups.trimStart().startsWith('window.LOCO_WARMUPS')) throw new Error('first script is not the warm-up questions');
let js = widgetSrc;

function edit(label, find, replace, expected = 1) {
    const count = typeof find === 'string' ? js.split(find).length - 1 : (js.match(find) || []).length;
    if (count !== expected) throw new Error(`${label}: expected ${expected}, found ${count}`);
    js = typeof find === 'string' ? js.split(find).join(replace) : js.replace(find, replace);
}

// ---------- Font and logo out of the script ----------
const font = js.match(/data:font\/woff2;base64,([A-Za-z0-9+/=]+)/);
const logo = js.match(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/);
if (!font || !logo) throw new Error('embedded font or logo not found');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'locohand.woff2'), Buffer.from(font[1], 'base64'));
fs.writeFileSync(path.join(outDir, 'logo.webp'), Buffer.from(logo[1], 'base64'));
edit('font', font[0], '/embed/signin/locohand.woff2');
edit('logo', logo[0], '/embed/signin/logo.webp');

// ---------- Mount on request instead of on load ----------
edit('start',
    '(function(){var host=document.getElementById("loco-signin");if(!host||host.shadowRoot)return;',
    'window.LocoSignin={mount:function(host){if(!host||host.shadowRoot)return;');
if (!js.endsWith('})();})();')) throw new Error('unexpected end of the widget script');
js = js.slice(0, -'})();'.length) + '}};';

// ---------- Links to platform pages ----------
edit('sign-up links', 'href=\\"/signup\\"', 'href=\\"/register\\"', 2);
edit('forgot-password link', 'href=\\"/forgot-password\\"', 'href=\\"/forgot-password\\"');

// ---------- Left panel: no results block, no course cards ----------
// Each block runs from its opening tag up to the block that follows it. The
// code that animates them finds nothing and does nothing.
function cut(label, start, next, mustContain) {
    const a = js.indexOf(start), b = js.indexOf(next, a);
    if (a === -1 || b === -1 || js.indexOf(start, a + 1) !== -1) throw new Error(`${label}: expected exactly one, followed by ${next}`);
    if (!mustContain.test(js.slice(a, b))) throw new Error(`${label}: unexpected content`);
    js = js.slice(0, a) + js.slice(b);
}
cut('results block', '<div class=\\"res\\">', '<div class=\\"crs\\">', /IMAT \d{4} results/);
cut('course cards', '<div class=\\"crs\\">', '<div class=\\"pcta\\">', /our courses/);

// ---------- Website links: no Thresholds or Study plan ----------
// Each appears twice: the panel's link row and its phone copy.
edit('Thresholds links', /<a href=\\"https:\/\/thisislocomotive\.com\/imat-thresholds\/\\">Thresholds[\s\S]*?<\\\/a>/g, '', 2);
edit('Study plan links', /<a href=\\"https:\/\/thisislocomotive\.com\/imat-study-plan\/\\">Study plan[\s\S]*?<\\\/a>/g, '', 2);

// ---------- An "info" look for notices ----------
edit('info alert style', '.alert[hidden]{display:none}',
    '.alert[hidden]{display:none}.alert.info{background:#EFEDFD;box-shadow:inset 0 0 0 1px #D8D2FB;color:#3B2F99;animation:none}');

// ---------- Dark theme ----------
// The design is light only. The login page sets data-theme="dark" on the
// widget's host element when the app is in dark mode, and these rules give
// the right side (page, card, fields, buttons, messages, warm-up) dark
// colours. The left panel is already dark navy and stays as it is.
const H = ':host([data-theme="dark"])';
const darkCss = `
${H}{color-scheme:dark;--ink:#ECE9F8;--muted:#A7A1C4;--line:#2A2350;--paper:#0E0A26}
${H} .stop a{color:#F3F1FF;background:#161034}
${H} .stop a:hover{box-shadow:inset 0 0 0 1px #4A4080}
${H} .form h1,${H} .wq-q,${H} .wq-r strong,${H} .wq-hl .try,${H} .newin a{color:#F3F1FF}
${H} .ticket{background:#161034;box-shadow:0 0 0 1px #2A2350,0 40px 70px -46px rgba(0,0,0,.85),0 12px 24px -18px rgba(0,0,0,.5)}
${H} .tk-perf{border-top-color:#2A2350}
${H} .eyeb{color:#B3A8FF;background:rgba(169,157,255,.12)}
${H} .g,${H} .g:hover,${H} .g:focus{background:#1C1640;color:var(--ink)}
${H} .g{box-shadow:inset 0 0 0 1px var(--line)}
${H} .g:hover,${H} .g:focus{box-shadow:inset 0 0 0 1px #4A4080,0 10px 22px -14px rgba(0,0,0,.6)}
${H} .or{color:#8E88AE!important}
${H} .lab a,${H} .wq-tag,${H} .f:focus-within .lab label{color:#B3A8FF}
${H} .in .ic{stroke:#7D77A0}
${H} .in:focus-within .ic{stroke:#B3A8FF}
${H} .in input{background-color:#1C1640!important}
${H} .in input:focus,${H} .in input.ok{background-color:#221B4A!important}
${H} .in input::placeholder{color:#6E688F}
${H} .in input:hover{box-shadow:inset 0 0 0 1px #4A4080}
${H} .in input:focus{box-shadow:inset 0 0 0 1.5px #A99DFF,0 0 0 4px rgba(169,157,255,.18)}
${H} .in input[aria-invalid="true"]{box-shadow:inset 0 0 0 1.5px #E5534B,0 0 0 4px rgba(229,83,75,.16)}
${H} .in input:-webkit-autofill{-webkit-box-shadow:inset 0 0 0 1px var(--line),0 0 0 40px #1C1640 inset}
${H} .eye{color:#8E88AE}
${H} .eye:hover,${H} .eye:focus{background:#262050;color:#F3F1FF}
${H} .err{color:#FF8A80}
${H} .caps{color:#F5C451}
${H} .alert{background:#3A161C;box-shadow:inset 0 0 0 1px #6E2730;color:#FFB3AA}
${H} .alert.info{background:#1F1A4D;box-shadow:inset 0 0 0 1px #3D3585;color:#D2CCFF}
${H} .rm input{background:#1C1640;box-shadow:inset 0 0 0 1.6px #4A4080}
${H} .rm input:hover{box-shadow:inset 0 0 0 1.6px #A99DFF}
${H} .rm input:checked{background:radial-gradient(circle,var(--gold) 0 3px,var(--violet) 3.6px);box-shadow:none}
${H} .secure,${H} .legal{color:#8E88AE}
${H} .secure svg,${H} .reass svg{stroke:#34C774}
${H} .go,${H} .go:hover,${H} .go:focus{background:radial-gradient(120% 180% at 0% 0%,rgba(169,157,255,.55),transparent 55%),#4F3FD6}
${H} .go{box-shadow:0 14px 26px -18px rgba(0,0,0,.9)!important}
${H} .go:hover{box-shadow:0 18px 30px -16px rgba(0,0,0,.95)!important}
${H} .wq{background:#161034;box-shadow:inset 0 0 0 1px var(--line),0 18px 36px -28px rgba(0,0,0,.7)}
${H} .wq-ic,${H} .wq-n{background:rgba(251,191,36,.14);color:#FBBF24}
${H} .wq-chev{stroke:#B3A8FF}
${H} .wq-o button{background:#1C1640;box-shadow:inset 0 0 0 1px var(--line);color:var(--ink)}
${H} .wq-o b{background:#161034;box-shadow:inset 0 0 0 1px #4A4080}
${H} .wq-o button:hover,${H} .wq-o button:focus{background:#241D4C;color:var(--ink);box-shadow:inset 0 0 0 1px #5A4F99}
${H} .wq-o button.ok{background:rgba(31,157,85,.16);box-shadow:inset 0 0 0 1px rgba(52,199,116,.55)}
${H} .wq-o button.no{background:rgba(200,55,45,.16);box-shadow:inset 0 0 0 1px rgba(255,138,128,.5)}
${H} .mob .nav a,${H} .mob .soc a,${H} .legal a:hover{color:#F3F1FF}
${H} .mob .nav svg{stroke:#B3A8FF}
${H} .mob .soc a{background:rgba(169,157,255,.12)}
${H} .mobx .f{background:rgba(169,157,255,.14);color:#F3F1FF}
${H} a:focus-visible,${H} button:focus-visible{outline-color:#A99DFF}
`.replace(/\n/g, '');
edit('dark theme', '"</style>"+"<main', `${JSON.stringify(darkCss)}+"</style>"+"<main`);

// ---------- A light/dark switch ----------
// A round sun/moon button: top right next to "Create a free account" on
// desktop, in the panel's top bar on phones (where that row is hidden). It
// fires "locomotive:theme"; the login page switches the app's theme, which
// comes back here as data-theme on the host (and sets aria-pressed).
const ICONS = '<svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg>'
    + '<svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const inJs = html => html.replace(/"/g, '\\"').replace(/<\//g, '<\\/');
const themeButton = cls => inJs(`<button class="thm ${cls}" type="button" aria-label="Dark mode" aria-pressed="false">${ICONS}</button>`);
edit('theme button (desktop)',
    '<a href=\\"/register\\">Create a free account<\\/a><\\/div><div class=\\"form\\">',
    `<a href=\\"/register\\">Create a free account<\\/a>${themeButton('thm-d')}<\\/div><div class=\\"form\\">`);
edit('theme button (phones)',
    '<\\/a><\\/div><div class=\\"ans\\"',
    `<\\/a>${themeButton('thm-m')}<\\/div><div class=\\"ans\\"`);
edit('theme button click',
    '<\\/main>";(function(){',
    '<\\/main>";R.querySelectorAll(".thm").forEach(function(b){b.addEventListener("click",function(){document.dispatchEvent(new CustomEvent("locomotive:theme"));});});(function(){');
const themeCss = `
.thm{display:inline-grid;place-items:center;flex:none;width:38px;height:38px;margin:0;padding:0;border:0;border-radius:999px;background:#fff;box-shadow:inset 0 0 0 1px var(--line);color:var(--navy);cursor:pointer;transition:box-shadow .2s ease}
.thm:hover{box-shadow:inset 0 0 0 1px #C9C1E6}
.thm svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.thm .sun{display:none}
${H} .thm .sun{display:block}
${H} .thm .moon{display:none}
${H} .thm-d{background:#161034;color:#F3F1FF}
${H} .thm-d:hover{box-shadow:inset 0 0 0 1px #4A4080}
.thm-m{display:none}
@media (max-width:900px){.thm-m{display:inline-grid;margin-left:-8px;background:rgba(21,12,73,.92);box-shadow:inset 0 0 0 1px rgba(255,255,255,.16);color:rgba(255,255,255,.86)}.ptop .home{margin-left:auto}}
`.replace(/\n/g, '');
edit('theme button style', '"</style>"+"<main', `${JSON.stringify(themeCss)}+"</style>"+"<main`);

const out = `// Generated by scripts/build-signin.mjs from the client's sign-in widget. Don't edit by hand.
${warmups.trim()}
${js}
`;
fs.writeFileSync(path.join(outDir, 'signin.js'), out);
console.log(`Wrote ${path.relative(process.cwd(), outDir)}: signin.js (${(out.length / 1024).toFixed(0)} KB), locohand.woff2, logo.webp`);
