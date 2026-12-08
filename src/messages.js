import { settings } from './settings.js';
import { speak, stop, isPlaying, onPlayerState } from './tts.js';
import { ask, PROMPTS } from './llm.js';
import { trackEncounters } from './vocab.js';
import { CJK_SPAN_RE, errorText, extractSpeech, hasCjk, hasLatin, hash, renderedText, stripCjk, toast } from './util.js';

const ctx = () => SillyTavern.getContext();

function mesElement(mesId) {
    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
}

function isCharacterMessage(msg) {
    return !!msg && !msg.is_user && !msg.is_system;
}

/** The welcome screen also shows an "Assistant" message; only act inside a real character chat. */
function inChat() {
    return !!ctx().getCurrentChatId?.();
}

function updateChatClass() {
    document.body.classList.toggle('ec-in-chat', inChat());
}

// ---------- Hide Chinese inside rendered messages ----------

function wrapCjk(root) {
    if (!root || !hasCjk(root.textContent)) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const p = node.parentElement;
            if (!p || p.closest('.ec-cjk, script, style, code, pre, .ec-translation')) return NodeFilter.FILTER_REJECT;
            return hasCjk(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
        const text = node.nodeValue;
        const frag = document.createDocumentFragment();
        let last = 0;
        CJK_SPAN_RE.lastIndex = 0;
        let m;
        while ((m = CJK_SPAN_RE.exec(text))) {
            if (m.index > last) frag.append(text.slice(last, m.index));
            const span = document.createElement('span');
            span.className = 'ec-cjk';
            span.textContent = m[0];
            frag.append(span);
            last = m.index + m[0].length;
        }
        if (last < text.length) frag.append(text.slice(last));
        node.replaceWith(frag);
    }
    // Blocks that held nothing but Chinese collapse completely while Chinese is hidden.
    root.querySelectorAll('p, li, blockquote, h1, h2, h3, h4, h5, h6').forEach((block) => {
        const clone = block.cloneNode(true);
        clone.querySelectorAll('.ec-cjk').forEach((n) => n.remove());
        if (!hasLatin(clone.textContent) && !/\d/.test(clone.textContent) && block.querySelector('.ec-cjk')) {
            block.classList.add('ec-cjk-only');
        }
    });
}

// ---------- Player bar ----------

function barHtml() {
    const rate = Number(settings().slowRate) || 0.75;
    return `
        <button class="ec-btn ec-play" title="Play"><i class="fa-solid fa-play"></i><span>Play</span></button>
        <button class="ec-btn ec-slow" title="Play slowly"><i class="fa-solid fa-gauge-simple-low"></i><span>${rate}x</span></button>
        <button class="ec-btn ec-text" title="Show or hide the text"><i class="fa-solid fa-eye"></i><span>Text</span></button>
        <button class="ec-btn ec-trans" title="Translate"><i class="fa-solid fa-language"></i></button>
        <span class="ec-status"></span>`;
}

export function processMessage(mesId) {
    const el = mesElement(mesId);
    const msg = ctx().chat[mesId];
    if (!el) return;
    if (!isCharacterMessage(msg) || !inChat()) {
        el.classList.remove('ec-char');
        el.querySelector('.ec-bar')?.remove();
        return;
    }
    el.classList.add('ec-char');
    const mesText = el.querySelector('.mes_text');
    if (!mesText) return;
    wrapCjk(mesText);

    let bar = el.querySelector('.ec-bar');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'ec-bar';
        bar.innerHTML = barHtml();
        mesText.before(bar);
    }

    const sig = `${msg.swipe_id ?? 0}:${hash(String(msg.mes || ''))}`;
    if (el.dataset.ecSig !== sig) {
        el.dataset.ecSig = sig;
        el.classList.remove('ec-revealed', 'ec-show-cjk');
        el.querySelector('.ec-translation')?.remove();
        bar.querySelector('.ec-status').textContent = '';
    }
    updateBar(el);
}

export function processAll() {
    updateChatClass();
    document.querySelectorAll('#chat .mes[mesid]').forEach((el) => processMessage(Number(el.getAttribute('mesid'))));
}

function speechFor(mesId) {
    const el = mesElement(mesId);
    const mesText = el?.querySelector('.mes_text');
    return extractSpeech(renderedText(mesText), settings().readMode);
}

function setStatus(mesId, text) {
    const status = mesElement(mesId)?.querySelector('.ec-status');
    if (status) status.textContent = text;
}

export async function playMessage(mesId, slow = false) {
    const text = speechFor(mesId);
    if (!text) {
        setStatus(mesId, 'Nothing to read');
        return;
    }
    const rate = slow ? (Number(settings().slowRate) || 0.75) : 1;
    try {
        setStatus(mesId, '');
        await speak(text, { rate, owner: `mes:${mesId}:${slow ? 'slow' : 'normal'}` });
    } catch (error) {
        setStatus(mesId, 'Audio failed');
        toast(errorText(error), 'error');
    }
}

function updateBar(el) {
    const id = el.getAttribute('mesid');
    const playing = isPlaying(`mes:${id}:normal`);
    const playingSlow = isPlaying(`mes:${id}:slow`);
    const play = el.querySelector('.ec-play');
    const slow = el.querySelector('.ec-slow');
    if (!play || !slow) return;
    play.classList.toggle('ec-active', playing);
    slow.classList.toggle('ec-active', playingSlow);
    play.querySelector('i').className = `fa-solid ${playing ? 'fa-stop' : 'fa-play'}`;
    play.querySelector('span').textContent = playing ? 'Stop' : 'Play';
    el.querySelector('.ec-text')?.classList.toggle('ec-active', el.classList.contains('ec-revealed'));
}

onPlayerState(() => {
    document.querySelectorAll('#chat .mes.ec-char').forEach(updateBar);
});

// ---------- Translation (only on request) ----------

async function translateMessage(mesId) {
    const el = mesElement(mesId);
    const msg = ctx().chat[mesId];
    if (!el || !msg) return;
    el.classList.add('ec-revealed');

    // The message already carries Chinese (hidden by us): just show it.
    if (el.querySelector('.ec-cjk')) {
        el.classList.toggle('ec-show-cjk');
        updateBar(el);
        return;
    }

    let box = el.querySelector('.ec-translation');
    if (box) {
        box.classList.toggle('ec-collapsed');
        return;
    }
    const mesText = el.querySelector('.mes_text');
    box = document.createElement('div');
    box.className = 'ec-translation';
    mesText.after(box);

    const sig = hash(String(msg.mes || ''));
    const saved = msg.extra?.ec_tr;
    if (saved && saved.h === sig) {
        box.textContent = saved.t;
        updateBar(el);
        return;
    }
    box.textContent = 'Translating…';
    updateBar(el);
    try {
        const english = stripCjk(renderedText(mesText));
        const zh = (await ask(PROMPTS.translate.system, PROMPTS.translate.user(english), 1200)).trim();
        box.textContent = zh;
        msg.extra = msg.extra || {};
        msg.extra.ec_tr = { h: sig, t: zh };
        ctx().saveChat?.();
    } catch (error) {
        box.remove();
        toast(errorText(error), 'error');
    }
}

// ---------- Wiring ----------

export function initMessages() {
    const chat = document.getElementById('chat');
    chat?.addEventListener('click', (e) => {
        const btn = e.target.closest('.ec-bar .ec-btn');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        const el = btn.closest('.mes');
        const mesId = Number(el.getAttribute('mesid'));
        if (btn.classList.contains('ec-play')) {
            if (isPlaying(`mes:${mesId}:normal`)) stop();
            else playMessage(mesId, false);
        } else if (btn.classList.contains('ec-slow')) {
            if (isPlaying(`mes:${mesId}:slow`)) stop();
            else playMessage(mesId, true);
        } else if (btn.classList.contains('ec-text')) {
            el.classList.toggle('ec-revealed');
            if (!el.classList.contains('ec-revealed')) el.classList.remove('ec-show-cjk');
            updateBar(el);
        } else if (btn.classList.contains('ec-trans')) {
            translateMessage(mesId);
        }
    });

    const { eventSource, eventTypes } = ctx();
    if (typeof eventSource.makeLast === 'function') eventSource.makeLast(eventTypes.CHARACTER_MESSAGE_RENDERED, onRendered);
    else eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, onRendered);
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        stop();
        updateChatClass();
        setTimeout(processAll, 0);
    });
    eventSource.on(eventTypes.MORE_MESSAGES_LOADED, () => setTimeout(processAll, 0));
    eventSource.on(eventTypes.MESSAGE_SWIPED, (mesId) => {
        stop();
        setTimeout(() => processMessage(Number(mesId)), 0);
    });
    for (const type of [eventTypes.MESSAGE_UPDATED, eventTypes.MESSAGE_EDITED]) {
        eventSource.on(type, (mesId) => setTimeout(() => processMessage(Number(mesId)), 0));
    }
    eventSource.on(eventTypes.MESSAGE_DELETED, () => stop());
}

function onRendered(mesId, type) {
    if (!settings().enabled || !inChat()) return;
    const id = Number(mesId);
    processMessage(id);
    const msg = ctx().chat[id];
    if (!isCharacterMessage(msg) || type === 'impersonate') return;
    try {
        trackEncounters(renderedText(mesElement(id)?.querySelector('.mes_text')));
    } catch (error) {
        console.warn('[English Coach] encounter tracking failed', error);
    }
    if (settings().autoPlay) playMessage(id, false);
}
