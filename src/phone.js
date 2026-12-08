import { save, settings } from './settings.js';
import { addWord, findWord } from './vocab.js';
import * as tts from './tts.js';
import { errorText, escapeHtml, setToaster, splitSentences } from './util.js';

let root = null;
let phoneEl = null;
let screensEl = null;
let ctxEl = null;
let wpopEl = null;
let sheetBg = null;
let sheetEl = null;
let toastEl = null;
let fab = null;
const screens = new Map();
let current = null;
let opened = false;

export const isOpen = () => opened;
export const currentScreen = () => current;
export const phone = () => phoneEl;

export const ic = (name, extra = '') => `<i class="fa-solid fa-${name}${extra ? ` ${extra}` : ''}"></i>`;
export const WAVE = '<svg class="ec-wave" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">'
    + '<circle cx="6" cy="12" r="1.7" fill="currentColor" stroke="none"/><path class="ec-a1" d="M10 8.3a5.2 5.2 0 0 1 0 7.4"/>'
    + '<path class="ec-a2" d="M14 4.8a10.2 10.2 0 0 1 0 14.4"/></svg>';

/** English words become tappable spans; everything else stays plain text. */
export function wordsHtml(text) {
    let i = 0;
    return String(text ?? '').split(/([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’-]*)/)
        .map((p, k) => (k % 2 ? `<span class="ec-w" data-i="${i++}">${escapeHtml(p)}</span>` : escapeHtml(p)))
        .join('');
}

export function header({ title = '', sub = '', back = 'home', right = '' } = {}) {
    return `<div class="ec-hd">
        ${back ? `<button class="ec-hb" data-go="${back}" title="返回">${ic('chevron-left')}</button>` : '<span class="ec-hb"></span>'}
        <div class="ec-ttl"><span class="ec-ttl-main">${title}</span><small class="ec-ttl-sub">${sub}</small></div>
        <span class="ec-sp"></span>${right}
    </div>`;
}

// ---------- Toast ----------

let toastTimer = null;
export function toast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('ec-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('ec-on'), Math.min(6000, 1500 + String(message).length * 70));
}

// ---------- Screens ----------

export function registerScreen(name, { el, onShow, onHide }) {
    el.classList.add('ec-scr');
    el.dataset.screen = name;
    screensEl.appendChild(el);
    screens.set(name, { el, onShow, onHide });
}

export function go(name, arg) {
    closePopovers();
    closeSheet();
    if (current && current !== name) screens.get(current)?.onHide?.();
    current = name;
    for (const [n, s] of screens) s.el.classList.toggle('ec-on', n === name);
    screens.get(name)?.onShow?.(arg);
}

export function open(screen = 'chat', arg) {
    if (!settings().enabled || !root) return;
    opened = true;
    root.classList.add('ec-open');
    document.body.classList.add('ec-phone-open');
    go(screen, arg);
}

export function close() {
    if (!opened) return;
    opened = false;
    root.classList.remove('ec-open');
    document.body.classList.remove('ec-phone-open');
    closePopovers();
    closeSheet();
    screens.get(current)?.onHide?.();
    document.dispatchEvent(new CustomEvent('ec:phone-closed'));
}

export function toggle() {
    if (opened) close();
    else open('chat');
}

// ---------- Context menu ----------

let menuItems = [];
let menuOpenedAt = 0;

/** items: [{ icon, label, run }] shown above (or below) the target element. */
export function openMenu(target, items) {
    closePopovers();
    if (!items.length) return;
    menuItems = items;
    menuOpenedAt = Date.now();
    ctxEl.innerHTML = items.map((x, i) => `<button data-i="${i}">${ic(x.icon)}<span>${escapeHtml(x.label)}</span></button>`).join('') + '<i class="ec-tip"></i>';
    ctxEl.classList.add('ec-on');
    const p = phoneEl.getBoundingClientRect();
    const r = target.getBoundingClientRect();
    const W = ctxEl.offsetWidth;
    const H = ctxEl.offsetHeight;
    const cx = r.left - p.left + r.width / 2;
    const x = Math.max(6, Math.min(p.width - W - 6, cx - W / 2));
    let y = r.top - p.top - H - 10;
    let up = true;
    if (y < 56) { y = r.bottom - p.top + 10; up = false; }
    ctxEl.style.left = `${x}px`;
    ctxEl.style.top = `${y}px`;
    ctxEl.classList.toggle('ec-up', up);
    ctxEl.classList.toggle('ec-down', !up);
    ctxEl.querySelector('.ec-tip').style.left = `${Math.max(10, Math.min(W - 24, cx - x - 7))}px`;
}

function closeMenu() {
    ctxEl?.classList.remove('ec-on');
}

// ---------- Word card ----------

let wp = null;

function sentenceAround(text, phrase) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    const low = phrase.toLowerCase();
    return splitSentences(clean).find((s) => s.toLowerCase().includes(low)) || clean.slice(0, 240);
}

function openWord(span) {
    const block = span.closest('[data-block]');
    if (!block) return;
    closePopovers();
    const spans = [...block.querySelectorAll('.ec-w')];
    const i = Number(span.dataset.i);
    wp = { spans, s: i, e: i, origin: i, block };
    renderWord();
}

const phrase = () => wp.spans.slice(wp.s, wp.e + 1).map((x) => x.textContent).join(' ');

function renderWord() {
    phoneEl.querySelectorAll('.ec-w.ec-sel').forEach((x) => x.classList.remove('ec-sel'));
    wp.spans.slice(wp.s, wp.e + 1).forEach((x) => x.classList.add('ec-sel'));
    const ph = phrase();
    const have = !!findWord(ph);
    wpopEl.innerHTML = `
        <div class="ec-wp-ph"><span>${escapeHtml(ph)}</span><button class="ec-wp-say" data-w="say" title="听一下">${ic('volume-high')}</button></div>
        <div class="ec-wp-row">
            <button data-w="l" title="把左边的词也选上">‹</button><button data-w="r" title="把右边的词也选上">›</button>
            <button data-w="reset">重置</button><span class="ec-sp"></span>
            <button class="ec-prim" data-w="save">${have ? '已在生词本' : '加入生词本'}</button>
        </div>
        <div class="ec-wp-hint">‹ › 把前后的词一起选上，可以存成词组</div>`;
    wpopEl.classList.add('ec-on');
    const p = phoneEl.getBoundingClientRect();
    const a = wp.spans[wp.s].getBoundingClientRect();
    const b = wp.spans[wp.e].getBoundingClientRect();
    const W = wpopEl.offsetWidth;
    const H = wpopEl.offsetHeight;
    const cx = (a.left + b.right) / 2 - p.left;
    const x = Math.max(6, Math.min(p.width - W - 6, cx - W / 2));
    let y = a.top - p.top - H - 10;
    if (y < 56) y = b.bottom - p.top + 10;
    wpopEl.style.left = `${x}px`;
    wpopEl.style.top = `${y}px`;
}

function closeWord() {
    wpopEl?.classList.remove('ec-on');
    phoneEl?.querySelectorAll('.ec-w.ec-sel').forEach((x) => x.classList.remove('ec-sel'));
    wp = null;
}

export function closePopovers() {
    closeMenu();
    closeWord();
}

// ---------- Bottom sheet ----------

let sheetHandler = null;
export function openSheet(html, onClick) {
    sheetEl.innerHTML = html;
    sheetHandler = onClick;
    sheetBg.classList.add('ec-on');
}
export function closeSheet() {
    sheetBg?.classList.remove('ec-on');
    sheetHandler = null;
}
export const sheet = () => sheetEl;

// ---------- Long press ----------

const lpHandlers = [];
export function onLongPress(fn) {
    lpHandlers.push(fn);
}

function initGestures() {
    let lp = null;
    let suppressUntil = 0;
    // The click that ends a touch long press must not count as a tap. A right click or a
    // contextmenu event is not followed by a click, so nothing is suppressed then.
    const fire = (el, suppress = false) => {
        if (suppress) suppressUntil = Date.now() + 700;
        navigator.vibrate?.(12);
        for (const fn of lpHandlers) fn(el);
    };
    phoneEl.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('#ecp .ec-ctx, #ecp .ec-wpop, #ecp .ec-hdmenu')) {
            closeMenu();
            if (!e.target.closest('.ec-w')) closeWord();
            phoneEl.querySelector('.ec-hdmenu.ec-on')?.classList.remove('ec-on');
        }
        const t = e.target.closest('[data-lp]');
        if (!t || (e.pointerType === 'mouse' && e.button !== 0)) return;
        lp = { t, x: e.clientX, y: e.clientY };
        lp.timer = setTimeout(() => {
            if (!lp) return;
            const el = lp.t;
            lp = null;
            fire(el, true);
        }, 450);
    });
    phoneEl.addEventListener('pointermove', (e) => {
        if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 8) {
            clearTimeout(lp.timer);
            lp = null;
        }
    });
    const cancel = () => {
        if (lp) clearTimeout(lp.timer);
        lp = null;
    };
    phoneEl.addEventListener('pointerup', cancel);
    phoneEl.addEventListener('pointercancel', cancel);
    phoneEl.addEventListener('contextmenu', (e) => {
        if (e.target.closest('input, textarea')) return;
        e.preventDefault();
        const t = e.target.closest('[data-lp]');
        if (t && Date.now() - menuOpenedAt > 700) {
            cancel();
            fire(t);
        }
    });
    phoneEl.addEventListener('click', (e) => {
        if (Date.now() < suppressUntil && !e.target.closest('.ec-ctx, .ec-wpop')) {
            suppressUntil = 0;
            e.stopPropagation();
            e.preventDefault();
        }
    }, true);
    phoneEl.addEventListener('scroll', () => closePopovers(), true);
}

// ---------- Floating button ----------

function placeFab() {
    if (!fab) return;
    const h = window.innerHeight;
    const top = Math.max(70, Math.min(h - 110, (Number(settings().fabTop) || 0.62) * h));
    fab.style.top = `${top}px`;
}

function initFab() {
    let drag = null;
    fab.addEventListener('pointerdown', (e) => {
        drag = { y: e.clientY, top: fab.offsetTop, moved: false };
        fab.setPointerCapture?.(e.pointerId);
    });
    fab.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const dy = e.clientY - drag.y;
        if (Math.abs(dy) > 6) drag.moved = true;
        if (drag.moved) fab.style.top = `${Math.max(70, Math.min(window.innerHeight - 110, drag.top + dy))}px`;
    });
    fab.addEventListener('pointerup', () => {
        if (!drag) return;
        if (drag.moved) {
            settings().fabTop = fab.offsetTop / window.innerHeight;
            save();
        } else {
            toggle();
        }
        drag = null;
    });
    fab.addEventListener('pointercancel', () => { drag = null; });
    window.addEventListener('resize', placeFab);
    placeFab();
}

export function setFabBadge(n) {
    const b = fab?.querySelector('.ec-badge');
    if (!b) return;
    b.textContent = n > 99 ? '99+' : n ? String(n) : '';
    b.hidden = !n;
}

export function applyEnabled() {
    const on = !!settings().enabled;
    if (fab) fab.hidden = !on;
    if (!on) close();
}

// ---------- Build ----------

export function buildPhone() {
    if (root) return;
    root = document.createElement('div');
    root.id = 'ecp';
    root.innerHTML = `<div class="ec-phone">
        <div class="ec-screens"></div>
        <div class="ec-ctx"></div>
        <div class="ec-wpop"></div>
        <div class="ec-sheet-bg"><div class="ec-sheet"></div></div>
        <div class="ec-toast"></div>
    </div>`;
    (document.getElementById('sheld') || document.body).appendChild(root);
    phoneEl = root.querySelector('.ec-phone');
    screensEl = root.querySelector('.ec-screens');
    ctxEl = root.querySelector('.ec-ctx');
    wpopEl = root.querySelector('.ec-wpop');
    sheetBg = root.querySelector('.ec-sheet-bg');
    sheetEl = root.querySelector('.ec-sheet');
    toastEl = root.querySelector('.ec-toast');

    fab = document.createElement('div');
    fab.id = 'ecp_fab';
    fab.title = '英语小手机';
    fab.innerHTML = `${ic('mobile-screen-button')}<i class="ec-badge" hidden></i>`;
    document.body.appendChild(fab);

    initFab();
    initGestures();
    applyEnabled();

    ctxEl.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-i]');
        if (!b) return;
        const item = menuItems[Number(b.dataset.i)];
        closeMenu();
        item?.run();
    });
    wpopEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-w]');
        if (!b || !wp) return;
        const k = b.dataset.w;
        if (k === 'l' && wp.s > 0) wp.s--;
        else if (k === 'r' && wp.e < wp.spans.length - 1) wp.e++;
        else if (k === 'reset') { wp.s = wp.origin; wp.e = wp.origin; }
        else if (k === 'say') {
            tts.speak(phrase(), { owner: 'word' }).catch((err) => toast(errorText(err)));
            return;
        } else if (k === 'save') {
            const ph = phrase().replace(/^[^A-Za-zÀ-ÿ]+|[^A-Za-zÀ-ÿ]+$/g, '');
            const sentence = wp.block.dataset.sentence || sentenceAround(wp.block.textContent, ph);
            const { word, isNew } = addWord(ph, sentence);
            toast(isNew ? `已加入生词本：${ph}` : `生词本里已有「${word.text}」，这句记成了新例句`);
            closeWord();
            return;
        }
        renderWord();
    });
    sheetBg.addEventListener('click', (e) => {
        if (e.target === sheetBg) { closeSheet(); return; }
        sheetHandler?.(e);
    });
    phoneEl.addEventListener('click', (e) => {
        const w = e.target.closest('.ec-w');
        if (w && w.closest('[data-block]')) {
            e.stopPropagation();
            openWord(w);
            return;
        }
        const g = e.target.closest('[data-go]');
        if (g) { go(g.dataset.go); return; }
        if (e.target.closest('[data-close]')) close();
    });
    setToaster((message) => {
        if (!opened) return false;
        toast(message);
        return true;
    });
    tts.setBlockedHandler(() => {
        if (opened) toast('点一下屏幕就能放出声音');
        else globalThis.toastr?.warning('点一下屏幕就能放出声音', 'English Coach');
    });
}
