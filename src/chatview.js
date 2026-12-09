import { addStat, data, save, settings } from './settings.js';
import * as tts from './tts.js';
import { checkResult, checking, typeLabel } from './mistakes.js';
import { trackEncounters } from './vocab.js';
import { ask, enqueue, hasProfile, PROMPTS } from './llm.js';
import { cancelRecording, markVoice, startRecording, stopRecording } from './asr.js';
import {
    WAVE, close, go, header, ic, isOpen, openMenu, onLongPress, registerScreen, setFabBadge, toast, wordsHtml,
} from './phone.js';
import {
    bodyFinished, cleanRaw, errorText, escapeHtml, estSeconds, extractBody, guessGender, hash, hasCjk, hasLatin, nameParts, normWord, parseTime,
    persistChat, setGenerating, splitMessage, timeLabel, uid,
} from './util.js';

const ctx = () => SillyTavern.getContext();

let el = null;
let list = null;
let ibar = null;
let input = null;
let busy = false;
let pendingVoice = false;

const segs = new Map(); // key -> { key, mesId, idx, t, text, src, zh, gloss }
const unplayed = new Set();
const showText = new Set();
const showZh = new Set();
const expanded = new Set();
const translating = new Set();
const checkOpen = new Set();
const durations = new Map(); // hash(text) -> seconds
const voiceCache = new Map(); // mesId:hash(mes) -> voice texts
const liveSeen = new Set(); // mesId:hash(text) of lines already announced during this generation
let queue = [];
let current = null;

// ---------- Message text ----------

// The reply as the model wrote it (not the page, which every preset's regex scripts change):
// only the story inside <content> when there is one, and never the reasoning.
function messageText(mesId) {
    return extractBody(ctx().chat[mesId]?.mes);
}

let genderCache = { key: null, value: null };

/** The character's and the persona's gender, guessed from their descriptions. */
function genders() {
    const c = ctx();
    const key = `${c.characterId}|${c.groupId || ''}|${c.name1}`;
    if (genderCache.key !== key) {
        let value = null;
        try {
            const f = c.groupId ? null : c.getCharacterCardFields?.();
            if (f) value = { char: guessGender(`${f.description || ''}\n${f.personality || ''}`), user: guessGender(f.persona) };
        } catch { /* older SillyTavern */ }
        genderCache = { key, value };
    }
    return genderCache.value;
}

/** Who is who in a reply, to tell the character's lines from what other people say. */
function splitOpts(msg) {
    const c = ctx();
    return {
        names: { char: [...nameParts(msg?.name), ...nameParts(c.name2)], user: nameParts(c.name1) },
        strict: !!(settings().enabled && settings().forceRules),
        genders: genders(),
    };
}

function splitOf(mesId, source = null, streaming = false) {
    return splitMessage(source ?? messageText(mesId), { ...splitOpts(ctx().chat[mesId]), streaming });
}

/** English lines the character said in a message (Chinese lines once they have been turned into English). */
function voicesOf(mesId) {
    const msg = ctx().chat[mesId];
    const key = `${mesId}:${hash(String(msg?.mes || ''))}`;
    if (!voiceCache.has(key)) voiceCache.set(key, splitOf(mesId).filter((s) => s.t === 'voice'));
    return voiceCache.get(key).map((s) => s.text || cachedEn(mesId, s.zh)).filter(Boolean);
}

// ---------- Chinese lines turned into English ----------

const enCache = new Map(); // hash(zh) -> English
const enJobs = new Map(); // hash(zh) -> Promise<English>

function cachedEn(mesId, zh) {
    if (!zh) return '';
    const h = hash(zh);
    return enCache.get(h) || ctx().chat[mesId]?.extra?.ec_en?.[h] || '';
}

/** Puts a finished English line into every phone message that waits for it. */
function applyEn(h, en) {
    for (const seg of segs.values()) {
        if (seg.zh && !seg.text && hash(seg.zh) === h) {
            seg.text = en;
            refreshSeg(seg.key);
        }
    }
}

/** The English text of a voice line, turning a Chinese line into English first. */
function toEnglish(seg) {
    if (seg.text) return Promise.resolve(seg.text);
    const h = hash(seg.zh || '');
    const hit = cachedEn(seg.mesId, seg.zh);
    if (hit) {
        applyEn(h, hit);
        return Promise.resolve(hit);
    }
    if (enJobs.has(h)) return enJobs.get(h);
    if (!hasProfile()) return Promise.reject(new Error('角色这句是中文，要转成英文，先在酒馆里连上模型'));
    const job = ask(PROMPTS.english.system, PROMPTS.english.user(seg.zh, charName()), 400)
        .then((reply) => {
            const en = String(reply).split('\n').map((x) => x.trim()).filter(Boolean)[0]?.replace(/^["“「']+|["”」']+$/g, '').trim() || '';
            if (!hasLatin(en)) throw new Error('没能把这句转成英文');
            enCache.set(h, en);
            const msg = ctx().chat[seg.mesId];
            if (msg) {
                msg.extra = msg.extra || {};
                msg.extra.ec_en = msg.extra.ec_en || {};
                msg.extra.ec_en[h] = en;
                persistChat();
            }
            return en;
        })
        .finally(() => enJobs.delete(h));
    enJobs.set(h, job);
    job.then((en) => applyEn(h, en), () => refreshAllWaiting(h));
    refreshAllWaiting(h);
    return job;
}

function refreshAllWaiting(h) {
    for (const seg of segs.values()) if (seg.zh && !seg.text && hash(seg.zh) === h) refreshSeg(seg.key);
}

function avatarHtml(mesId, msg) {
    const img = document.querySelector(`#chat .mes[mesid="${mesId}"] .avatar img`);
    if (img?.getAttribute('src')) return `<img src="${escapeHtml(img.src)}" alt="">`;
    return escapeHtml(String(msg?.name || '?').trim().charAt(0).toUpperCase() || '?');
}

export function charName() {
    const c = ctx();
    if (c.groupId) return c.groups?.find((g) => g.id === c.groupId)?.name || '群聊';
    return c.name2 || '';
}

// ---------- Translations stored in the chat file ----------

function cachedZh(seg) {
    if (seg.gloss) return seg.gloss;
    return ctx().chat[seg.mesId]?.extra?.ec_zh?.[hash(seg.text)] || '';
}

function storeZh(seg, zh) {
    const msg = ctx().chat[seg.mesId];
    if (!msg) return;
    msg.extra = msg.extra || {};
    msg.extra.ec_zh = msg.extra.ec_zh || {};
    msg.extra.ec_zh[hash(seg.text)] = zh;
    persistChat();
}

async function toggleZh(key) {
    const seg = segs.get(key);
    if (!seg) return;
    if (showZh.has(key)) {
        showZh.delete(key);
        refreshSeg(key);
        return;
    }
    showZh.add(key);
    if (cachedZh(seg)) { refreshSeg(key); return; }
    if (!hasProfile()) {
        showZh.delete(key);
        toast('要翻成中文，先在酒馆里连上模型');
        return;
    }
    translating.add(key);
    refreshSeg(key);
    try {
        const zh = (await enqueue(() => ask(PROMPTS.translate.system, PROMPTS.translate.user(seg.text), 500))).trim();
        storeZh(seg, zh);
    } catch (error) {
        showZh.delete(key);
        toast(errorText(error));
    } finally {
        translating.delete(key);
        refreshSeg(key);
    }
}

// ---------- Favourites ----------

function favOf(seg) {
    if (!seg.text) return null;
    const chatId = ctx().getCurrentChatId?.();
    return data().favs.find((f) => f.chatId === chatId && f.text === seg.text);
}

function toggleFav(key) {
    const seg = segs.get(key);
    if (!seg) return;
    if (!seg.text) { toast('这句还没转成英文，先点一下播放'); return; }
    const d = data();
    const f = favOf(seg);
    if (f) {
        d.favs = d.favs.filter((x) => x !== f);
        toast('已取消收藏');
    } else {
        d.favs.unshift({ id: uid(), text: seg.text, zh: cachedZh(seg), char: charName(), chatId: ctx().getCurrentChatId?.() || '', at: Date.now() });
        toast('已放进语音收藏');
    }
    save();
    refreshSeg(key);
    document.dispatchEvent(new CustomEvent('ec:notebook-changed'));
}

// ---------- Rendering ----------

/** With "listen first" on, a tap shows the text; with it off, a tap hides it. */
const textOn = (key) => (settings().listenFirst ? showText.has(key) : !showText.has(key));

function voiceRow(seg, ava) {
    const secs = (seg.text && durations.get(hash(seg.text))) || (seg.text ? estSeconds(seg.text) : Math.max(1, Math.round((seg.zh || '').length / 4)));
    const width = Math.min(210, 74 + secs * 9);
    const playing = tts.isPlaying(seg.key);
    const converting = !seg.text && enJobs.has(hash(seg.zh || ''));
    const zhOn = showZh.has(seg.key);
    const zh = cachedZh(seg);
    let trans = '';
    if (textOn(seg.key)) {
        trans = seg.text
            ? `<div class="ec-trans" data-block data-sentence="${escapeHtml(seg.text)}">${wordsHtml(seg.text)}</div>`
            : `<div class="ec-trans ec-muted">${converting ? '正在转成英文…' : '这句是中文，点播放会先转成英文'}</div>`;
    }
    return `<div class="ec-row" data-seg="${seg.key}">
        <div class="ec-ava">${ava}</div>
        <div class="ec-col">
            <div class="ec-vline">
                <div class="ec-bub ec-voice${playing ? ' ec-playing' : ''}${converting ? ' ec-loading' : ''}" data-lp data-play="${seg.key}" style="width:${width}px">${WAVE}<span class="ec-dur">${secs}″</span></div>
                ${unplayed.has(seg.key) ? '<i class="ec-dot"></i>' : ''}
                ${favOf(seg) ? `<span class="ec-favmark">${ic('star')}</span>` : ''}
            </div>
            ${trans}
            ${zhOn ? `<div class="ec-zh">${translating.has(seg.key) ? '正在翻成中文…' : escapeHtml(zh)}</div>` : ''}
        </div>
    </div>`;
}

function narrHtml(seg) {
    const long = seg.text.length > 140 && !expanded.has(seg.key);
    const zhOn = showZh.has(seg.key);
    return `<div class="ec-narr${long ? ' ec-clamp' : ''}" data-seg="${seg.key}" data-lp>
        <div class="ec-ntext" data-block>${wordsHtml(seg.text)}</div>
        ${seg.text.length > 140 ? `<button class="ec-more" data-act="expand">${expanded.has(seg.key) ? '收起' : '展开全文'}</button>` : ''}
        ${zhOn ? `<div class="ec-zh">${translating.has(seg.key) ? '正在翻成中文…' : escapeHtml(cachedZh(seg))}</div>` : ''}
    </div>`;
}

function checkHtml(mesId, msg) {
    if (checking.has(mesId)) return '<div class="ec-chk ec-wait">正在检查语法…</div>';
    const r = checkResult(msg);
    if (!r) return '';
    if (!r.errs.length) return '<div class="ec-chk ec-ok">✓ 没发现问题</div>';
    const key = `${mesId}:${hash(String(msg.mes))}`;
    const openNow = checkOpen.has(key);
    let h = `<button class="ec-chk" data-act="fix" data-key="${key}">${ic('pen')}${r.errs.length} 处可以改 ${openNow ? '▴' : '▾'}</button>`;
    if (openNow) {
        h += `<div class="ec-fix">${r.errs.map((e) => `<div class="ec-fx">
            <div class="ec-tags"><span class="ec-tag">${escapeHtml(typeLabel(e.type))}</span>${e.point ? `<span class="ec-tag ec-tag-g">${escapeHtml(e.point)}</span>` : ''}</div>
            <div><del>${escapeHtml(e.wrong)}</del> → <ins>${escapeHtml(e.right)}</ins></div>
            <div class="ec-ex">${escapeHtml(e.explain)}</div></div>`).join('')}
            ${r.corrected ? `<div class="ec-cor"><span>改后：</span>${escapeHtml(r.corrected)}</div>` : ''}</div>`;
    }
    return h;
}

function userHtml(mesId, msg) {
    const text = cleanRaw(msg.mes);
    return `<div class="ec-row ec-me">
        <div class="ec-ava">${avatarHtml(mesId, msg)}</div>
        <div class="ec-col">
            <div class="ec-bub" data-block>${wordsHtml(text)}</div>
            ${msg.extra?.ec_voice ? `<span class="ec-vtag">${ic('microphone')}语音输入</span>` : ''}
            ${checkHtml(mesId, msg)}
        </div>
    </div>`;
}

/** Builds the phone messages for one SillyTavern message. `live` marks new voice lines as unplayed. */
function renderGroup(mesId, { live = false, known = null, streaming = false, source = null } = {}) {
    const msg = ctx().chat[mesId];
    if (!msg || msg.is_system) return null;
    const g = document.createElement('div');
    g.className = 'ec-group';
    g.dataset.mes = String(mesId);
    if (msg.is_user) {
        g.innerHTML = userHtml(mesId, msg);
        return g;
    }
    const ava = avatarHtml(mesId, msg);
    const fresh = [];
    const html = splitOf(mesId, source, streaming).map((p, idx) => {
        const key = `${mesId}:${idx}:${hash(p.src || p.text)}`;
        const seg = { ...p, key, mesId, idx };
        if (seg.zh && !seg.text) seg.text = cachedEn(mesId, seg.zh);
        segs.set(key, seg);
        const textKey = `${mesId}:${hash(p.src || p.text)}`;
        if (live && p.t === 'voice' && !(known && known.has(key)) && !liveSeen.has(textKey)) {
            liveSeen.add(textKey);
            unplayed.add(key);
            fresh.push(key);
        }
        return p.t === 'voice' ? voiceRow(seg, ava) : narrHtml(seg);
    }).join('');
    // A new line the character said in Chinese: start turning it into English right away.
    for (const key of fresh) {
        const seg = segs.get(key);
        if (!seg.text && hasProfile()) setTimeout(() => toEnglish(seg).catch(() => { }), 0);
    }
    g.innerHTML = html;
    g.fresh = fresh;
    return g;
}

function groupEl(mesId) {
    return list.querySelector(`.ec-group[data-mes="${mesId}"]`);
}

function placeGroup(mesId, g) {
    const old = groupEl(mesId);
    if (old) {
        if (g) old.replaceWith(g);
        else old.remove();
        return;
    }
    if (!g) return;
    const next = [...list.querySelectorAll('.ec-group')].find((x) => Number(x.dataset.mes) > mesId);
    if (next) next.before(g);
    else list.insertBefore(g, list.querySelector('.ec-typing-row'));
}

function refreshSeg(key) {
    const seg = segs.get(key);
    const node = list?.querySelector(`[data-seg="${CSS.escape(key)}"]`);
    if (!seg || !node) return;
    const msg = ctx().chat[seg.mesId];
    const tmp = document.createElement('div');
    tmp.innerHTML = seg.t === 'voice' ? voiceRow(seg, avatarHtml(seg.mesId, msg)) : narrHtml(seg);
    node.replaceWith(tmp.firstElementChild);
}

function refreshUser(mesId) {
    const g = renderGroup(mesId);
    placeGroup(mesId, g);
}

function nearBottom() {
    return list.scrollHeight - list.scrollTop - list.clientHeight < 160;
}

function scrollBottom(force = false) {
    if (!list || (!force && !nearBottom())) return;
    requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
}

export function renderAll() {
    if (!list) return;
    stopPlayback();
    segs.clear();
    voiceCache.clear();
    list.innerHTML = '';
    const c = ctx();
    list.classList.toggle('ec-hide-narr', !settings().showNarr);
    if (!c.getCurrentChatId?.()) {
        list.innerHTML = '<div class="ec-empty">在酒馆里打开一个角色的聊天，<br>这里就是你们的对话。</div>';
        updateHeader();
        updateBadges();
        return;
    }
    let lastTs = null;
    const frag = document.createDocumentFragment();
    c.chat.forEach((msg, i) => {
        const ts = parseTime(msg?.send_date);
        const g = renderGroup(i);
        if (!g) return;
        if (ts && (!lastTs || ts - lastTs > 15 * 60e3)) {
            const t = document.createElement('div');
            t.className = 'ec-time';
            t.textContent = timeLabel(ts);
            frag.appendChild(t);
        }
        if (ts) lastTs = ts;
        frag.appendChild(g);
    });
    list.appendChild(frag);
    if (busy) showTyping();
    placeLevelCards();
    updateHeader();
    updateBadges();
    scrollBottom(true);
}

function showTyping() {
    if (!list || list.querySelector('.ec-typing-row')) return;
    const c = ctx();
    const lastChar = [...c.chat.keys()].reverse().find((i) => !c.chat[i].is_user && !c.chat[i].is_system);
    const row = document.createElement('div');
    row.className = 'ec-row ec-typing-row';
    row.innerHTML = `<div class="ec-ava">${lastChar === undefined ? '…' : avatarHtml(lastChar, c.chat[lastChar])}</div>
        <div class="ec-col"><div class="ec-bub"><div class="ec-typing"><i></i><i></i><i></i></div></div></div>`;
    list.appendChild(row);
    scrollBottom();
}

function removeTyping() {
    list?.querySelector('.ec-typing-row')?.remove();
}

/** Shows the messages of a new reply one after another, like a chat app. */
function revealStaggered(g) {
    const items = [...g.children];
    items.forEach((x) => x.classList.add('ec-pending'));
    items.forEach((x, i) => setTimeout(() => {
        x.classList.remove('ec-pending');
        x.animate?.([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
        scrollBottom();
    }, i * 550));
}

// ---------- Header, badges ----------

export const unreadCount = () => unplayed.size;

function updateHeader() {
    if (!el) return;
    el.querySelector('.ec-ttl-main').textContent = charName() || 'English Coach';
    el.querySelector('.ec-ttl-sub').textContent = busy ? '对方正在输入…' : '';
    const pill = el.querySelector('.ec-pill');
    const st = levelState();
    pill.hidden = !st;
    if (st) {
        pill.classList.toggle('ec-ready', st.ready);
        pill.textContent = st.ready ? `第 ${st.level} 关可闯` : `闯关 ${st.count}/${st.every}`;
    }
    el.querySelector('.ec-send').textContent = busy ? '停止' : '发送';
    el.querySelector('.ec-send').classList.toggle('ec-stop', busy);
}

function updateBadges() {
    setFabBadge(unplayed.size);
    document.dispatchEvent(new CustomEvent('ec:badges'));
}

// ---------- Playback ----------

function stopPlayback() {
    queue = [];
    current = null;
    tts.stop();
}

function playSeg(key, { rate = 1, fromQueue = false } = {}) {
    const seg = segs.get(key);
    if (!seg) return;
    if (!fromQueue) queue = [];
    current = key;
    if (unplayed.delete(key)) {
        refreshSeg(key);
        updateBadges();
    }
    addStat('heard');
    // A Chinese line is turned into English first, then spoken.
    toEnglish(seg)
        .then((text) => (current === key ? tts.speak(text, { rate, owner: key }) : null))
        .catch((error) => {
            toast(errorText(error));
            if (current !== key) return;
            current = null;
            playNext();
        });
    const next = queue[0] && segs.get(queue[0]);
    if (next) prefetchSeg(next);
}

function prefetchSeg(seg) {
    toEnglish(seg).then((text) => tts.prefetch(text)).catch(() => { });
}

function playNext() {
    const key = queue.shift();
    if (key) playSeg(key, { fromQueue: true });
}

function queueVoices(keys) {
    const add = keys.filter((k) => segs.has(k) && k !== current && !queue.includes(k));
    queue.push(...add);
    // Start making every new clip now, so the next one is ready when the current one ends.
    add.forEach((k) => prefetchSeg(segs.get(k)));
    if (!current) playNext();
}

tts.onEnded((owner) => {
    if (owner && owner === current) {
        current = null;
        playNext();
    }
});

tts.onPlayerState((st) => {
    if (!list) return;
    list.querySelectorAll('.ec-voice').forEach((b) => {
        const k = b.dataset.play;
        b.classList.toggle('ec-playing', st.owner === k);
        b.classList.toggle('ec-loading', st.loading === k);
    });
    if (st.owner && st.duration && segs.get(st.owner)?.text) {
        const seg = segs.get(st.owner);
        const secs = Math.max(1, Math.round(st.duration));
        if (durations.get(hash(seg.text)) !== secs) {
            durations.set(hash(seg.text), secs);
            const b = list.querySelector(`[data-play="${CSS.escape(st.owner)}"] .ec-dur`);
            if (b) b.textContent = `${secs}″`;
        }
    }
});

// ---------- Levels (one challenge every N lines) ----------

function levelMeta() {
    const c = ctx();
    if (!c.getCurrentChatId?.() || !c.chatMetadata) return null;
    if (!c.chatMetadata.ec_level) c.chatMetadata.ec_level = { level: 1, from: 0, done: [] };
    const m = c.chatMetadata.ec_level;
    if (m.from > c.chat.length) m.from = c.chat.length;
    return m;
}

/** Progress of the current level: how many lines since it started, and where it became ready. */
export function levelState() {
    const meta = levelMeta();
    if (!meta) return null;
    const every = Math.max(5, Number(settings().levelEvery) || 20);
    const chat = ctx().chat;
    let count = 0;
    let readyAt = -1;
    const lines = [];
    for (let i = meta.from; i < chat.length; i++) {
        const msg = chat[i];
        if (!msg || msg.is_system) continue;
        if (msg.is_user) {
            if (hasLatin(cleanRaw(msg.mes))) count++;
        } else {
            const vs = voicesOf(i);
            count += vs.length;
            lines.push(...vs);
        }
        if (count >= every) { readyAt = i; break; }
    }
    return { level: meta.level, from: meta.from, every, count: Math.min(count, every), ready: readyAt >= 0, readyAt, lines, done: meta.done || [] };
}

/** Words saved in this chat from the given lines. */
export function levelWords(lines) {
    const chatId = ctx().getCurrentChatId?.();
    const norm = lines.map(normWord);
    return data().words.filter((w) => w.chatId === chatId && w.sentence && norm.some((l) => l.includes(normWord(w.sentence)) || normWord(w.sentence).includes(l)));
}

export function completeLevel() {
    const meta = levelMeta();
    const st = levelState();
    if (!meta || !st?.ready) return;
    meta.done = meta.done || [];
    meta.done.push({ level: meta.level, after: st.readyAt, at: Date.now() });
    meta.level++;
    meta.from = st.readyAt + 1;
    const c = ctx();
    (c.saveMetadataDebounced || c.saveMetadata)?.();
    placeLevelCards();
    updateHeader();
    updateBadges();
}

function placeLevelCards() {
    if (!list) return;
    list.querySelectorAll('.ec-qcard').forEach((x) => x.remove());
    const st = levelState();
    if (!st) return;
    const put = (after, html, cls) => {
        const g = groupEl(after);
        if (!g) return;
        const card = document.createElement('div');
        card.className = `ec-qcard ${cls}`;
        card.innerHTML = html;
        g.after(card);
    };
    for (const d of st.done) {
        put(d.after, `<div class="ec-qi">${ic('check')}</div><div class="ec-qt">第 ${d.level} 关已通过</div>`, 'ec-done');
    }
    if (st.ready) {
        put(st.readyAt, `<div class="ec-qi">${ic('trophy')}</div><div class="ec-qt">已经聊了 ${st.every} 句</div>
            <div class="ec-qs">第 ${st.level} 关：题目从这 ${st.every} 句里出，全部答对才过关</div>
            <button class="ec-btn" data-act="quiz">去闯关</button>`, '');
    }
}

// ---------- SillyTavern events ----------

function onCharRendered(mesId, type) {
    if (!settings().enabled || !list) return;
    mesId = Number(mesId);
    closeStream();
    removeTyping();
    const old = groupEl(mesId);
    const known = new Set(old ? [...old.querySelectorAll('[data-seg]')].map((x) => x.dataset.seg) : []);
    const wasReady = levelState()?.ready;
    const g = renderGroup(mesId, { live: true, known });
    placeGroup(mesId, g);
    if (g) {
        if (g.fresh.length && !known.size) revealStaggered(g);
        if (type !== 'impersonate') trackEncounters(g.textContent);
        if (isOpen() && settings().autoPlay && g.fresh.length) queueVoices(g.fresh);
    }
    placeLevelCards();
    if (!wasReady && levelState()?.ready) document.dispatchEvent(new CustomEvent('ec:level-ready'));
    updateHeader();
    updateBadges();
    scrollBottom();
}

// ---------- Live voices while the reply is still being written ----------

let genType = null;
let streamTimer = null;
let streamClosed = true; // set once the finished message is rendered, so a late tick cannot undo it

function closeStream() {
    clearTimeout(streamTimer);
    streamTimer = null;
    streamClosed = true;
}

let streamText = '';
let continueFrom = '';

function onStreamToken(text) {
    if (!settings().enabled || !list || !busy || streamClosed || genType === 'impersonate') return;
    // The raw text from the model. The page shows a "fixed" copy where unfinished quotes are
    // already closed, which would turn half a sentence into a voice line.
    streamText = continueFrom + String(text ?? '');
    if (streamTimer) return;
    streamTimer = setTimeout(() => {
        streamTimer = null;
        streamTick();
    }, 200);
}

function streamTick() {
    if (!busy || streamClosed) return;
    const c = ctx();
    const mesId = c.chat.length - 1;
    const msg = c.chat[mesId];
    if (!msg || msg.is_user || msg.is_system) return;
    const old = groupEl(mesId);
    const known = new Set(old ? [...old.querySelectorAll('[data-seg]')].map((x) => x.dataset.seg) : []);
    // Only the story (inside <content> when the preset uses it); unfinished reasoning or status blocks are left out.
    const final = bodyFinished(streamText);
    const source = extractBody(streamText, { streaming: !final });
    const g = renderGroup(mesId, { live: true, known, streaming: !final, source });
    if (!g || !g.children.length) return;
    const same = old && [...g.children].map((x) => x.dataset.seg).join('|') === [...old.children].map((x) => x.dataset.seg).join('|');
    if (same) return;
    placeGroup(mesId, g);
    for (const node of g.children) {
        if (!known.has(node.dataset.seg)) node.animate?.([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
    }
    if (g.fresh.length) {
        if (isOpen() && settings().autoPlay) queueVoices(g.fresh);
        updateBadges();
    }
    scrollBottom();
}

function rerender(mesId) {
    if (!list) return;
    mesId = Number(mesId);
    setTimeout(() => {
        placeGroup(mesId, renderGroup(mesId));
        placeLevelCards();
        updateHeader();
    }, 60);
}

function initEvents() {
    const { eventSource, eventTypes: E } = ctx();
    const on = (type, fn) => E[type] && eventSource.on(E[type], fn);
    on('CHAT_CHANGED', () => {
        genderCache.key = null;
        unplayed.clear();
        showText.clear();
        showZh.clear();
        expanded.clear();
        checkOpen.clear();
        busy = false;
        renderAll();
    });
    if (typeof eventSource.makeLast === 'function') eventSource.makeLast(E.CHARACTER_MESSAGE_RENDERED, onCharRendered);
    else eventSource.on(E.CHARACTER_MESSAGE_RENDERED, onCharRendered);
    on('USER_MESSAGE_RENDERED', (mesId) => {
        placeGroup(Number(mesId), renderGroup(Number(mesId)));
        placeLevelCards();
        updateHeader();
        scrollBottom(true);
    });
    for (const t of ['MESSAGE_SWIPED', 'MESSAGE_UPDATED', 'MESSAGE_EDITED']) on(t, rerender);
    on('MESSAGE_DELETED', () => renderAll());
    on('GENERATION_STARTED', (type, _opts, dryRun) => {
        if (dryRun || type === 'quiet') return;
        busy = true;
        genType = type;
        streamClosed = false;
        streamText = '';
        const last = ctx().chat.at(-1);
        continueFrom = type === 'continue' && last && !last.is_user ? String(last.mes || '') : '';
        liveSeen.clear();
        setGenerating(true);
        if (type !== 'impersonate') showTyping();
        updateHeader();
    });
    on('STREAM_TOKEN_RECEIVED', onStreamToken);
    const ended = () => {
        busy = false;
        closeStream();
        setGenerating(false);
        removeTyping();
        updateHeader();
    };
    on('GENERATION_ENDED', ended);
    on('GENERATION_STOPPED', ended);
    document.addEventListener('ec:check', (e) => {
        const mesId = e.detail?.mesId;
        if (Number.isInteger(mesId) && ctx().chat[mesId]?.is_user) refreshUser(mesId);
    });
    document.addEventListener('ec:settings-changed', (e) => {
        const k = e.detail?.key;
        if (k === 'showNarr') list?.classList.toggle('ec-hide-narr', !settings().showNarr);
        if (k === 'listenFirst' || k === 'levelEvery') renderAll();
        if (k === 'showMic') updateMic();
    });
}

// ---------- Sending ----------

function sendText(text, { voice = false } = {}) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    if (busy) { toast('对方还在输入，稍等一下'); return false; }
    if (!ctx().getCurrentChatId?.()) { toast('先在酒馆里打开一个聊天'); return false; }
    const ta = document.getElementById('send_textarea');
    const btn = document.getElementById('send_but');
    if (!ta || !btn) { toast('找不到酒馆的输入框'); return false; }
    ta.value = clean;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    if (voice) markVoice();
    stopPlayback();
    btn.click();
    return true;
}

function sendFromInput() {
    if (busy) {
        document.getElementById('mes_stop')?.click();
        return;
    }
    const v = input.value;
    if (!v.trim()) return;
    if (sendText(v, { voice: pendingVoice })) {
        input.value = '';
        pendingVoice = false;
        ibar.classList.remove('ec-has-text');
    }
}

let voiceMode = false;
function setVoiceMode(on) {
    voiceMode = on;
    ibar.classList.toggle('ec-voice-mode', on);
    el.querySelector('[data-act="mode"]').innerHTML = ic(on ? 'keyboard' : 'microphone');
}

function updateMic() {
    const show = !!settings().showMic;
    el.querySelector('[data-act="mode"]').hidden = !show;
    if (!show && voiceMode) setVoiceMode(false);
}

function initHold(btn) {
    const rec = el.querySelector('.ec-rec');
    let startedAt = 0;
    let starting = null;
    let startError = null;
    btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture?.(e.pointerId);
        stopPlayback();
        startedAt = Date.now();
        startError = null;
        starting = startRecording().catch((err) => { startError = err; });
        btn.classList.add('ec-down');
        btn.textContent = '松开 结束';
        rec.querySelector('span').textContent = '正在听… 松开结束';
        rec.classList.add('ec-on');
    });
    const finish = async () => {
        if (!startedAt) return;
        const held = Date.now() - startedAt;
        startedAt = 0;
        btn.classList.remove('ec-down');
        btn.textContent = '按住 说话';
        await starting;
        if (startError) {
            rec.classList.remove('ec-on');
            toast(errorText(startError));
            return;
        }
        if (held < 450) {
            cancelRecording();
            rec.classList.remove('ec-on');
            toast('说话时间太短');
            return;
        }
        rec.querySelector('span').textContent = '正在识别…';
        try {
            const text = await stopRecording();
            rec.classList.remove('ec-on');
            if (!text) { toast('没听清，再说一次'); return; }
            if (settings().autoSend) {
                sendText(text, { voice: true });
            } else {
                input.value = input.value.trim() ? `${input.value.trim()} ${text}` : text;
                pendingVoice = true;
                ibar.classList.add('ec-has-text');
                setVoiceMode(false);
            }
        } catch (error) {
            rec.classList.remove('ec-on');
            toast(errorText(error));
        }
    };
    btn.addEventListener('pointerup', finish);
    btn.addEventListener('pointercancel', finish);
}

// ---------- Header menu ----------

function clickSt(selector) {
    const node = document.querySelector(selector);
    if (!node) { toast('现在用不了这个操作'); return; }
    node.click();
}

const HEADER_MENU = [
    { k: 'swipe', icon: 'shuffle', label: '换一个回复' },
    { k: 'back', icon: 'arrow-left', label: '回到上一个回复' },
    { k: 'cont', icon: 'forward', label: '让他接着说' },
    { k: 'close', icon: 'chevron-down', label: '收起小手机' },
];

function runHeaderMenu(k) {
    if (k === 'close') { close(); return; }
    if (busy) { toast('正在生成，稍等一下'); return; }
    const last = ctx().chat.at(-1);
    if ((k === 'swipe' || k === 'back') && (!last || last.is_user)) { toast('最后一条不是对方的回复'); return; }
    if (k === 'swipe') clickSt('#chat .last_mes .swipe_right');
    if (k === 'back') clickSt('#chat .last_mes .swipe_left');
    if (k === 'cont') clickSt('#option_continue');
}

// ---------- Screen ----------

export function initChat() {
    el = document.createElement('section');
    el.innerHTML = `${header({
        title: '', back: 'home',
        right: `<button class="ec-pill" data-go="quiz" hidden></button><button class="ec-hb" data-act="menu" title="更多">${ic('ellipsis')}</button>`,
    })}
        <div class="ec-hdmenu">${HEADER_MENU.map((m) => `<button data-m="${m.k}">${ic(m.icon)}${m.label}</button>`).join('')}</div>
        <div class="ec-list"></div>
        <div class="ec-ibar">
            <button class="ec-ib" data-act="mode" title="语音 / 键盘">${ic('microphone')}</button>
            <input class="ec-ifield" type="text" enterkeyhint="send" autocomplete="off" autocapitalize="sentences" placeholder="用英语回复…">
            <button class="ec-hold">按住 说话</button>
            <button class="ec-send">发送</button>
        </div>
        <div class="ec-rec"><div class="ec-bars"><i></i><i></i><i></i><i></i><i></i></div><span>正在听…</span></div>`;
    list = el.querySelector('.ec-list');
    ibar = el.querySelector('.ec-ibar');
    input = el.querySelector('.ec-ifield');
    registerScreen('chat', {
        el,
        onShow: () => { updateHeader(); scrollBottom(true); },
        onHide: () => stopPlayback(),
    });

    input.addEventListener('input', () => ibar.classList.toggle('ec-has-text', !!input.value.trim()));
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            sendFromInput();
        }
    });
    el.querySelector('.ec-send').addEventListener('click', sendFromInput);
    initHold(el.querySelector('.ec-hold'));

    el.addEventListener('click', (e) => {
        const a = e.target.closest('[data-act]');
        if (a) {
            const act = a.dataset.act;
            if (act === 'mode') { setVoiceMode(!voiceMode); return; }
            if (act === 'menu') { el.querySelector('.ec-hdmenu').classList.toggle('ec-on'); return; }
            if (act === 'quiz') { go('quiz', { start: 'level' }); return; }
            if (act === 'expand') {
                const key = a.closest('[data-seg]')?.dataset.seg;
                if (key) {
                    if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
                    refreshSeg(key);
                }
                return;
            }
            if (act === 'fix') {
                const key = a.dataset.key;
                if (checkOpen.has(key)) checkOpen.delete(key); else checkOpen.add(key);
                refreshUser(Number(key.split(':')[0]));
                return;
            }
        }
        const m = e.target.closest('[data-m]');
        if (m) {
            el.querySelector('.ec-hdmenu').classList.remove('ec-on');
            runHeaderMenu(m.dataset.m);
            return;
        }
        const p = e.target.closest('[data-play]');
        if (p) {
            const key = p.dataset.play;
            if (tts.isPlaying(key)) stopPlayback();
            else playSeg(key);
        }
    });

    onLongPress((target) => {
        const key = target.dataset.seg || target.dataset.play || target.closest('[data-seg]')?.dataset.seg;
        const seg = key && segs.get(key);
        if (!seg) return;
        if (seg.t === 'voice') {
            openMenu(target, [
                {
                    icon: 'align-left',
                    label: textOn(key) ? '收起英文' : '转英文',
                    run: () => {
                        if (showText.has(key)) showText.delete(key); else showText.add(key);
                        refreshSeg(key);
                        if (textOn(key) && !seg.text) toEnglish(seg).catch((error) => toast(errorText(error)));
                    },
                },
                { icon: 'language', label: showZh.has(key) ? '收起中文' : '转中文', run: () => toggleZh(key) },
                { icon: 'gauge-simple', label: `慢放 ${settings().slowRate}x`, run: () => playSeg(key, { rate: Number(settings().slowRate) || 0.75 }) },
                { icon: 'star', label: favOf(seg) ? '取消收藏' : '收藏', run: () => toggleFav(key) },
            ]);
        } else if (hasLatin(seg.text) && !hasCjk(seg.text)) {
            openMenu(target, [{ icon: 'language', label: showZh.has(key) ? '收起翻译' : '翻成中文', run: () => toggleZh(key) }]);
        }
    });

    initEvents();
    updateMic();
    renderAll();
}
