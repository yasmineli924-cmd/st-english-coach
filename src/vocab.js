import { data, save, settings } from './settings.js';
import { ask, enqueue, hasProfile, parseJson, PROMPTS, NoProfileError } from './llm.js';
import { escapeHtml, errorText, hasLatin, normWord, splitSentences, stripCjk, toast, uid, wordPattern } from './util.js';

const MAX_EXAMPLES = 8;

// ---------- Data ----------

export function findWord(text) {
    const key = normWord(text);
    return data().words.find((w) => normWord(w.text) === key || (w.lemma && normWord(w.lemma) === key));
}

function addExample(word, sentence) {
    const s = String(sentence || '').trim();
    if (!s) return false;
    word.ex = Array.isArray(word.ex) ? word.ex : [];
    if (normWord(word.sentence) === normWord(s) || word.ex.some((e) => normWord(e.s) === normWord(s))) return false;
    word.ex.unshift({ s, at: Date.now() });
    word.ex.length = Math.min(word.ex.length, MAX_EXAMPLES);
    return true;
}

export function addWord(text, sentence) {
    const ctx = SillyTavern.getContext();
    const existing = findWord(text);
    if (existing) {
        addExample(existing, sentence);
        save();
        toast(`"${existing.text}" is already in your notebook.`);
        return existing;
    }
    const word = {
        id: uid(),
        text,
        lemma: '',
        sentence,
        char: ctx.name2 || '',
        chatId: ctx.getCurrentChatId?.() || '',
        addedAt: Date.now(),
        status: 'pending',
        info: null,
        ex: [],
        seen: 0,
        srs: { box: 0, due: 0 },
    };
    data().words.unshift(word);
    save();
    toast(`Saved: ${text}`, 'success');
    defineWord(word);
    return word;
}

export function deleteWord(id) {
    const d = data();
    d.words = d.words.filter((w) => w.id !== id);
    save();
}

let warnedNoProfile = false;

export function defineWord(word) {
    if (!hasProfile()) {
        if (!warnedNoProfile) {
            warnedNoProfile = true;
            toast('Word saved. Choose an analysis connection profile to get its meaning.', 'warning');
        }
        return Promise.resolve();
    }
    word.status = 'pending';
    return enqueue(async () => {
        try {
            const reply = await ask(PROMPTS.define.system, PROMPTS.define.user(word.text, word.sentence), 600);
            const info = parseJson(reply);
            word.info = {
                lemma: String(info.lemma || ''),
                ipa: String(info.ipa || ''),
                pos: String(info.pos || ''),
                zh: String(info.zh || ''),
                zh_more: String(info.zh_more || ''),
                en: String(info.en || ''),
                note: String(info.note || ''),
            };
            word.lemma = word.info.lemma;
            word.status = 'ok';
            delete word.err;
        } catch (error) {
            word.status = error instanceof NoProfileError ? 'pending' : 'error';
            word.err = errorText(error);
            console.warn('[English Coach] define failed', error);
        }
        save();
        document.dispatchEvent(new CustomEvent('ec:notebook-changed'));
    });
}

export function retryPending() {
    const list = data().words.filter((w) => w.status !== 'ok');
    list.forEach((w) => defineWord(w));
    return list.length;
}

/** Records later appearances of saved words in a new character message (no UI change in chat). */
export function trackEncounters(text) {
    const words = data().words;
    if (!words.length || !text) return;
    const sentences = splitSentences(stripCjk(text));
    let changed = false;
    for (const w of words) {
        const forms = [w.text, w.lemma].filter(Boolean);
        const re = new RegExp(`\\b(?:${forms.map(wordPattern).join('|')})\\b`, 'i');
        const hit = sentences.find((s) => re.test(s));
        if (!hit) continue;
        w.seen = (w.seen || 0) + 1;
        w.lastSeen = Date.now();
        addExample(w, hit);
        changed = true;
    }
    if (changed) save();
}

// ---------- Long press → bubble ----------

const LONG_PRESS_MS = 480;
let pressTimer = null;
let pressStart = null;
let bubble = null;
let bubbleScrollTop = 0;

function caretAt(x, y, scope) {
    // Text selection is disabled on messages; enable it for a moment so the hit test finds text.
    const prev = scope.style.userSelect;
    const prevWebkit = scope.style.webkitUserSelect;
    scope.style.userSelect = 'text';
    scope.style.webkitUserSelect = 'text';
    let node = null;
    let offset = 0;
    try {
        if (document.caretPositionFromPoint) {
            const p = document.caretPositionFromPoint(x, y);
            if (p) { node = p.offsetNode; offset = p.offset; }
        }
        if (!node && document.caretRangeFromPoint) {
            const r = document.caretRangeFromPoint(x, y);
            if (r) { node = r.startContainer; offset = r.startOffset; }
        }
    } finally {
        scope.style.userSelect = prev;
        scope.style.webkitUserSelect = prevWebkit;
    }
    if (!node || node.nodeType !== Node.TEXT_NODE || !scope.contains(node)) return null;
    return { node, offset };
}

const TOKEN_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

/** Finds the word under the finger and the sentence around it. */
function pickAt(x, y, mesText) {
    const caret = caretAt(x, y, mesText);
    if (!caret) return null;
    const block = caret.node.parentElement.closest('p, li, blockquote, h1, h2, h3, h4, h5, h6, td, .mes_text') || mesText;
    const range = document.createRange();
    range.setStart(block, 0);
    range.setEnd(caret.node, caret.offset);
    const offset = range.toString().length;
    const blockText = block.textContent || '';

    // Sentence boundaries around the offset.
    let start = offset;
    while (start > 0 && !/[.!?…\n]/.test(blockText[start - 1])) start--;
    let end = offset;
    while (end < blockText.length && !/[.!?…\n]/.test(blockText[end])) end++;
    while (end < blockText.length && /[.!?…"”’)]/.test(blockText[end])) end++;
    const raw = blockText.slice(start, end);

    const tokens = [];
    let m;
    TOKEN_RE.lastIndex = 0;
    while ((m = TOKEN_RE.exec(raw))) tokens.push({ s: m.index, e: m.index + m[0].length });
    if (!tokens.length) return null;
    const local = offset - start;
    let index = tokens.findIndex((t) => local >= t.s && local <= t.e);
    if (index === -1) return null;
    if (!hasLatin(raw.slice(tokens[index].s, tokens[index].e))) return null;
    const sentence = stripCjk(raw).replace(/^["“'‘\s]+/, '').replace(/["”’\s]+$/, '').trim();
    return { raw, tokens, from: index, to: index, origin: index, sentence };
}

function phraseOf(pick) {
    return stripCjk(pick.raw.slice(pick.tokens[pick.from].s, pick.tokens[pick.to].e)).replace(/\s+/g, ' ').trim();
}

function closeBubble() {
    bubble?.remove();
    bubble = null;
}

function showBubble(pick, x, y) {
    closeBubble();
    bubble = document.createElement('div');
    bubble.className = 'ec-bubble';
    bubble.innerHTML = `
        <div class="ec-bubble-phrase"></div>
        <div class="ec-bubble-row">
            <button class="ec-btn" data-act="left" title="Add the word on the left"><i class="fa-solid fa-angles-left"></i></button>
            <button class="ec-btn" data-act="right" title="Add the word on the right"><i class="fa-solid fa-angles-right"></i></button>
            <button class="ec-btn" data-act="reset" title="Back to one word"><i class="fa-solid fa-rotate-left"></i></button>
            <button class="ec-btn ec-primary" data-act="save" title="Save to notebook"><i class="fa-solid fa-bookmark"></i><span>Save</span></button>
            <button class="ec-btn" data-act="close" title="Close"><i class="fa-solid fa-xmark"></i></button>
        </div>`;
    const render = () => {
        bubble.querySelector('.ec-bubble-phrase').textContent = phraseOf(pick);
    };
    render();
    bubble.addEventListener('pointerdown', (e) => e.stopPropagation());
    bubble.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'left' && pick.from > 0) pick.from--;
        if (act === 'right' && pick.to < pick.tokens.length - 1) pick.to++;
        if (act === 'reset') { pick.from = pick.origin; pick.to = pick.origin; }
        if (act === 'save') { addWord(phraseOf(pick), pick.sentence); closeBubble(); return; }
        if (act === 'close') { closeBubble(); return; }
        render();
    });
    document.body.appendChild(bubble);
    bubbleScrollTop = document.getElementById('chat')?.scrollTop || 0;
    const w = bubble.offsetWidth;
    const h = bubble.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2));
    const top = y - h - 18 > 8 ? y - h - 18 : Math.min(window.innerHeight - h - 8, y + 24);
    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
}

function cancelPress() {
    clearTimeout(pressTimer);
    pressTimer = null;
    pressStart = null;
}

export function initLongPress() {
    const chat = document.getElementById('chat');
    if (!chat) return;

    chat.addEventListener('pointerdown', (e) => {
        if (!settings().enabled || !SillyTavern.getContext().getCurrentChatId?.()) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const mesText = e.target.closest('.mes .mes_text');
        if (!mesText || e.target.closest('a, button, .ec-bar')) return;
        cancelPress();
        pressStart = { x: e.clientX, y: e.clientY, mesText };
        pressTimer = setTimeout(() => {
            const start = pressStart;
            cancelPress();
            if (!start) return;
            const pick = pickAt(start.x, start.y, start.mesText);
            if (pick) {
                navigator.vibrate?.(15);
                showBubble(pick, start.x, start.y);
            }
        }, LONG_PRESS_MS);
    });
    chat.addEventListener('pointermove', (e) => {
        if (pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) cancelPress();
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) chat.addEventListener(type, cancelPress);
    chat.addEventListener('scroll', () => {
        cancelPress();
        // Small automatic scrolls (smooth scrolling, streaming) should not close the bubble.
        if (bubble && Math.abs(chat.scrollTop - bubbleScrollTop) > 40) closeBubble();
    }, { passive: true });
    chat.addEventListener('contextmenu', (e) => {
        if (settings().enabled && e.target.closest('.mes .mes_text')) e.preventDefault();
    });
    document.addEventListener('pointerdown', (e) => {
        if (bubble && !bubble.contains(e.target)) closeBubble();
    });
}

export function wordHtml(text, sentence) {
    // Bold the word inside its sentence for display.
    const safe = escapeHtml(sentence || '');
    if (!text) return safe;
    try {
        const re = new RegExp(`\\b(${wordPattern(text)})\\b`, 'i');
        return safe.replace(re, '<b>$1</b>');
    } catch {
        return safe;
    }
}
