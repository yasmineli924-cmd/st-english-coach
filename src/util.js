// Character ranges treated as "Chinese" (CJK ideographs, kana, CJK and full-width punctuation).
export const CJK_CLASS = '\\u2E80-\\u2FDF\\u3000-\\u303F\\u3040-\\u30FF\\u3100-\\u312F\\u31A0-\\u31BF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uFE30-\\uFE4F\\uFF00-\\uFFEF';
const CJK_TEST = new RegExp(`[${CJK_CLASS}]`);
const CJK_LETTERS = /[㐀-䶿一-鿿豈-﫿぀-ヿ]/g;
// A bracketed note that contains Chinese, e.g. "(你好！)", or a plain run of Chinese.
export const CJK_SPAN_RE = new RegExp(
    `[（(【\\[][^）)】\\]\\n]*[${CJK_CLASS}][^）)】\\]\\n]*[）)】\\]]|[${CJK_CLASS}](?:[${CJK_CLASS}\\s]*[${CJK_CLASS}])?`,
    'g',
);

export function hasCjk(text) {
    return CJK_TEST.test(text || '');
}

export function hasLatin(text) {
    return /[A-Za-z]/.test(text || '');
}

/** Removes Chinese text (and brackets that only held Chinese) from an English line. */
export function stripCjk(text) {
    return String(text || '')
        .replace(CJK_SPAN_RE, ' ')
        .replace(/[(（【[]\s*[^A-Za-z0-9()（）【】[\]]*\s*[)）】\]]/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/ +([,.!?;:])/g, '$1')
        .trim();
}

/** Chinese notes inside an English line, e.g. "Hi (你好)" -> "你好". */
function cjkGloss(text) {
    return (String(text || '').match(CJK_SPAN_RE) || [])
        .map((s) => s.replace(/^[（(【[]\s*|\s*[）)】\]]$/g, '').trim())
        .filter((s) => hasCjk(s))
        .join(' ')
        .trim();
}

function mostlyEnglish(text) {
    const en = stripCjk(text);
    const latin = (en.match(/[A-Za-z]/g) || []).length;
    const cjk = (String(text).match(CJK_LETTERS) || []).length;
    return latin >= 2 && latin >= cjk;
}

// ---------- Message text ----------

const SKIP_TAGS = new Set(['PRE', 'CODE', 'STYLE', 'SCRIPT', 'DETAILS', 'SUMMARY', 'IFRAME', 'TEXTAREA', 'BUTTON', 'SVG', 'IMG', 'VIDEO', 'AUDIO', 'SELECT']);
const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR', 'SECTION', 'ARTICLE', 'HR', 'UL', 'OL', 'TABLE']);

/** Text of a rendered message (after the user's regex scripts and markdown), with *emphasis* kept as asterisks. */
export function domText(root) {
    let out = '';
    const walk = (node) => {
        for (const ch of node.childNodes) {
            if (ch.nodeType === 3) { out += ch.nodeValue; continue; }
            if (ch.nodeType !== 1) continue;
            const tag = ch.tagName;
            if (SKIP_TAGS.has(tag) || ch.hidden || ch.style?.display === 'none') continue;
            if (tag === 'BR') { out += '\n'; continue; }
            const block = BLOCK_TAGS.has(tag);
            const em = tag === 'EM' || tag === 'I';
            if (block) out += '\n';
            if (em) out += '*';
            walk(ch);
            if (em) out += '*';
            if (block) out += '\n';
        }
    };
    walk(root);
    return out.replace(/ /g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Raw message text without reasoning blocks, code and HTML. */
export function cleanRaw(mes) {
    return String(mes || '')
        .replace(/<(think|thinking|reasoning|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/<(details|style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h\d)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
        .replace(/\r/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

const QUOTE_RE = /"([^"\n]{1,3000})"|“([^”]{1,3000})”|「([^」]{1,3000})」|『([^』]{1,3000})』/g;

function isSpeechTag(text) {
    if (text.includes('\n')) return false;
    return hasCjk(text) ? text.replace(/\s/g, '').length <= 12 : text.split(/\s+/).length <= 4;
}

/**
 * Splits one character reply into phone messages, in order:
 * every English line in quotes becomes a voice message; the text around it becomes narration.
 * Quotes that are mostly Chinese stay inside the narration.
 * `streaming`: the text is still being written, so only finished parts are returned
 * (closed quotes and the narration before them, or complete lines when there are no quotes).
 */
export function splitMessage(source, { streaming = false } = {}) {
    let text = String(source || '').replace(/\r/g, '');
    const out = [];
    const pushNarr = (s) => {
        let clean = s.replace(/\*+/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
        const prev = out[out.length - 1];
        // A bracketed Chinese note right after a line is that line's translation.
        const note = clean.match(/^[（(【[]([^）)】\]\n]*)[）)】\]]/);
        if (note && prev?.t === 'voice' && !prev.gloss && hasCjk(note[1])) {
            prev.gloss = note[1].trim();
            clean = clean.slice(note[0].length).trim();
        }
        if (!clean || !/[\p{L}\p{N}]/u.test(clean)) return;
        if (prev?.t === 'narr') prev.text += `\n${clean}`;
        else out.push({ t: 'narr', text: clean });
    };
    const pushVoice = (inner) => {
        const raw = inner.replace(/\*+/g, '');
        out.push({ t: 'voice', text: stripCjk(raw).replace(/\s+/g, ' ').trim(), gloss: cjkGloss(raw) });
    };

    let last = 0;
    let found = false;
    let m;
    QUOTE_RE.lastIndex = 0;
    while ((m = QUOTE_RE.exec(text))) {
        const inner = m[1] ?? m[2] ?? m[3] ?? m[4];
        if (!mostlyEnglish(inner)) continue;
        pushNarr(text.slice(last, m.index));
        pushVoice(inner);
        last = QUOTE_RE.lastIndex;
        found = true;
    }
    if (found) {
        if (!streaming) pushNarr(text.slice(last));
    } else {
        if (streaming) {
            // A quote may still be open, or the last line unfinished: wait for more text.
            if (/["“「『]/.test(text)) return [];
            const cut = text.lastIndexOf('\n');
            if (cut < 0) return [];
            text = text.slice(0, cut);
        }
        // No English dialogue in quotes: *actions* and Chinese lines are narration, English lines are speech.
        for (const part of text.split(/(\*[^*\n]+\*)/)) {
            if (!part.trim()) continue;
            if (/^\*[^*\n]+\*$/.test(part)) { pushNarr(part); continue; }
            for (const line of part.split(/\n+/)) {
                if (!line.trim()) continue;
                if (mostlyEnglish(line)) pushVoice(line);
                else pushNarr(line);
            }
        }
    }
    return out.filter((s, i) => s.t === 'voice'
        ? !!s.text
        : !(out[i - 1]?.t === 'voice' && out[i + 1]?.t === 'voice' && isSpeechTag(s.text)));
}

export function splitSentences(text) {
    return (String(text || '').match(/[^.!?…\n]+[.!?…]+["”’)\]]*|[^.!?…\n]+/g) || [])
        .map((s) => s.trim())
        .filter(Boolean);
}

/** Estimated length of a spoken line in seconds. */
export function estSeconds(text) {
    return Math.max(1, Math.round(String(text || '').split(/\s+/).filter(Boolean).length / 2.6));
}

// ---------- Misc ----------

/** cyrb53 string hash, returned as a base-36 string. */
export function hash(str) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function escapeRegex(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normWord(text) {
    return String(text || '').toLowerCase().replace(/[’]/g, '\'').replace(/\s+/g, ' ').trim();
}

export function shuffle(list) {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

export function errorText(error) {
    if (!error) return '未知错误';
    let msg = error.message || String(error);
    if (error.cause?.message) msg += `（${error.cause.message}）`;
    return msg;
}

let toaster = null;

/** The phone registers its own toast here; it returns false while the phone is closed. */
export function setToaster(fn) {
    toaster = fn;
}

/** Shows a short notice in the phone, or through SillyTavern's toastr when the phone is closed. */
export function notify(message, type = 'info') {
    if (toaster?.(message, type)) return;
    const fn = globalThis.toastr?.[type] ?? globalThis.toastr?.info;
    if (fn) fn(message, 'English Coach', { timeOut: type === 'error' ? 6000 : 2500, preventDuplicates: true });
    else console.log('[English Coach]', message);
}

export function parseTime(value) {
    if (typeof value === 'number') return value;
    if (!value) return null;
    let t = Date.parse(value);
    if (Number.isNaN(t)) t = Date.parse(String(value).replace(/(\d)(am|pm)$/i, '$1 $2'));
    return Number.isNaN(t) ? null : t;
}

export function timeLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((startOfDay(now) - startOfDay(d)) / 864e5);
    if (days === 0) return hm;
    if (days === 1) return `昨天 ${hm}`;
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

export function formatDate(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Returns a version of a regex-escaped word that also matches simple inflections. */
export function wordPattern(text) {
    const words = normWord(text).split(' ').map(escapeRegex);
    const last = words.pop();
    const stem = last.length > 3 && /e$/.test(last) ? `${last.slice(0, -1)}(?:e|es|ed|ing)` : `${last}(?:s|es|ed|d|ing)?`;
    return [...words, stem].join('\\s+');
}

// ---------- Saving our notes inside the chat file ----------

let saveTimer = null;
let dirty = false;
let generating = false;

/** Saves the chat a little later, never while SillyTavern is generating (it saves at the end anyway). */
export function persistChat() {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        if (generating || !dirty) return;
        dirty = false;
        Promise.resolve(SillyTavern.getContext().saveChat?.()).catch(() => { });
    }, 1500);
}

const idleWaiters = [];

export function setGenerating(on) {
    generating = on;
    if (!on && dirty) persistChat();
    if (!on) idleWaiters.splice(0).forEach((fn) => fn());
}

/** Resolves once SillyTavern is not generating a chat reply (gives up waiting after `maxMs`). */
export function whenIdle(maxMs = 120000) {
    if (!generating) return Promise.resolve();
    return new Promise((resolve) => {
        idleWaiters.push(resolve);
        setTimeout(resolve, maxMs);
    });
}
