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

// ---------- The story part of a raw reply ----------

// Presets wrap their reasoning in tags like <thinking>; it must never reach the phone.
const THINK = 'think|thinking|thought|thoughts|reasoning|reason|analysis|analyze|cot|plan|planning|reflection|reflect|scratchpad|inner_?monologue|思考|思维链|思维|思路|分析|推理|构思';
const THINK_BLOCK = new RegExp(`<\\s*(${THINK})(?:\\s[^>]*)?>[\\s\\S]*?<\\s*\\/\\s*\\1\\s*>`, 'gi');
const THINK_CLOSE = new RegExp(`<\\s*\\/\\s*(?:${THINK})\\s*>`, 'gi');
const THINK_TO_END = new RegExp(`<\\s*(?:${THINK})(?:\\s[^>]*)?>[\\s\\S]*$`, 'i');
// Tags presets put the story itself in, most common first.
const BODY_TAGS = ['content', '正文', 'maintext', 'main_text', 'main', 'story', 'narrative', 'roleplay', 'reply', 'response', 'output', 'body'];
// Ordinary HTML that may style the story; everything else in angle brackets is a preset's own block.
const HTML_TAGS = 'a|abbr|b|bdi|bdo|big|blockquote|br|center|cite|code|del|dfn|div|em|font|h[1-6]|hr|i|img|ins|kbd|li|mark|ol|p|pre|q|rp|rt|ruby|s|samp|small|span|strike|strong|sub|sup|table|tbody|td|th|thead|tr|tt|u|ul|var|wbr';
const TAG_NAME = `(?!(?:${HTML_TAGS})(?![\\w\\u4e00-\\u9fff:.-]))[A-Za-z_\\u4e00-\\u9fff][\\w\\u4e00-\\u9fff:.-]*`;
const CUSTOM_BLOCK = new RegExp(`<(${TAG_NAME})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/\\1\\s*>`, 'gi');
const CUSTOM_SINGLE = new RegExp(`<${TAG_NAME}(?:\\s[^>]*)?\\/>`, 'gi');
const CUSTOM_OPEN = new RegExp(`<(${TAG_NAME})(?:\\s[^>]*)?>`, 'gi');

function lastMatch(text, re) {
    let found = null;
    for (const m of text.matchAll(re)) found = m;
    return found;
}

/** The story inside <content> (or a similar tag), or null when the reply has no such tag. */
function bodyBlock(text) {
    for (const name of BODY_TAGS) {
        const open = new RegExp(`<${name}(?:\\s[^>]*)?>`, 'gi');
        const close = new RegExp(`<\\/${name}\\s*>`, 'i');
        const parts = [];
        let from = 0;
        let m;
        while ((m = open.exec(text)) && m.index >= from) {
            const rest = text.slice(m.index + m[0].length);
            const end = rest.search(close);
            parts.push(end >= 0 ? rest.slice(0, end) : rest);
            if (end < 0) break;
            from = m.index + m[0].length + end;
            open.lastIndex = from;
        }
        if (parts.length) return parts.join('\n');
    }
    return null;
}

/** Removes a preset's own blocks (status bars, summaries, variables) and keeps their text in `removed`. */
function stripBlocks(text, streaming, removed) {
    let prev;
    do {
        prev = text;
        text = text.replace(CUSTOM_BLOCK, (_all, _name, inner) => {
            removed.push(inner);
            return '\n';
        });
    } while (text !== prev);
    text = text.replace(CUSTOM_SINGLE, '\n');
    if (streaming) {
        // A block that is still being written, and a tag that is only half there.
        const open = lastMatch(text, CUSTOM_OPEN);
        if (open) text = text.slice(0, open.index);
        text = text.replace(/<[^>\n]*$/, '');
    }
    return text;
}

/**
 * The part of a raw reply that the phone shows: without reasoning, and when the preset wraps the
 * story in <content> (or a similar tag), only what is inside it. Works the same for every preset,
 * because it reads the message as the model wrote it, not the page after the preset's regex scripts.
 */
/** Tags written as &lt;thinking&gt; or with full-width brackets become real tags. */
function normalizeTags(text) {
    return text
        .replace(/&lt;(\/?\s*[A-Za-z_一-鿿][^&<>\n]{0,40}?)&gt;/gi, '<$1>')
        .replace(/＜(\/?\s*[A-Za-z_一-鿿][^＜＞<>\n]{0,40}?)＞/g, '<$1>');
}

/** SillyTavern's own reasoning delimiters (Advanced Formatting → Reasoning), when they are custom. */
function stDelimiters() {
    try {
        const r = globalThis.SillyTavern?.getContext?.().powerUserSettings?.reasoning;
        const prefix = String(r?.prefix || '').trim();
        const suffix = String(r?.suffix || '').trim();
        // Only a real marker such as 【思考结束】, never bare punctuation that ordinary text also has.
        return suffix.length >= 3 && /\p{L}/u.test(suffix) ? { prefix, suffix } : null;
    } catch {
        return null;
    }
}

function withoutReasoning(raw) {
    let text = normalizeTags(String(raw || '').replace(/\r/g, '')).replace(/<!--[\s\S]*?(?:-->|$)/g, '');
    text = text.replace(THINK_BLOCK, '\n');
    // Some models start inside their reasoning, so only the closing tag is there.
    const orphan = lastMatch(text, THINK_CLOSE);
    if (orphan) text = text.slice(orphan.index + orphan[0].length);
    const st = stDelimiters();
    if (st && !/^<\s*\/?\s*(?:think|thinking|reasoning)\s*>$/i.test(st.suffix)) {
        const at = text.lastIndexOf(st.suffix);
        if (at >= 0) text = text.slice(at + st.suffix.length);
    }
    return text;
}

/** True when the reply's <content> block (or similar) is already closed, so the story text is final. */
export function bodyFinished(raw) {
    const text = withoutReasoning(raw);
    for (const name of BODY_TAGS) {
        const open = lastMatch(text, new RegExp(`<${name}(?:\\s[^>]*)?>`, 'gi'));
        if (open) return new RegExp(`<\\/${name}\\s*>`, 'i').test(text.slice(open.index));
    }
    return false;
}

export function extractBody(raw, { streaming = false } = {}) {
    let text = withoutReasoning(raw);
    const body = bodyBlock(text);
    text = body ?? text.replace(THINK_TO_END, '');
    const removed = [];
    let out = stripBlocks(text, streaming, removed);
    if (!streaming && removed.length && !/[\p{L}\p{N}]/u.test(cleanRaw(out))) {
        // Everything sat inside some unknown tag: take the biggest one.
        out = stripBlocks(removed.sort((a, b) => b.length - a.length)[0], false, []);
    }
    return cleanRaw(out);
}

// ---------- Who says a quoted line ----------

const ZH_SAY = /说|讲|问|答|喊|嚷|吼|叫道|笑道|叹道|骂道|怒道|开口|嘟囔|嘀咕|低语|回应|插嘴|道(?=\s*[：:，,]|\s*$)/;
const EN_SAY = /\b(?:said|says|say|told|tells|spoke|speaks|began|begins|cried|cries|replied|replies|(?:ask|whisper|shout|call|add|mutter|murmur|answer|laugh|yell|growl|sigh|continue|interrupt|exclaim|chuckle|grumble|hiss|tease|greet|joke|insist|explain|bark|purr|respond|scream|sneer|scoff|drawl|groan|warn|admit|declare|retort|gasp|offer|announce|snap)(?:s|es|ed|d|ped)?)\b/i;
const HE = /他(?!们)|\b(?:he|him|his)\b/i;
const SHE = /她(?!们)|\b(?:she|her)\b/i;
const THEY = /他们|她们|它|\bthey\b/i;
const SECOND_PERSON = /你|\byou\b/i;
const FILLER = /^(?:然后|接着|随后|于是|这时|此时|同时|最后|说完|片刻后|过了一会儿?|and|then|finally)[，,\s]*/i;

function nameAt(text, names) {
    let best = -1;
    for (const n of names) {
        const i = /^[\x20-\x7e]+$/.test(n) ? text.search(new RegExp(`\\b${escapeRegex(n)}\\b`, 'i')) : text.indexOf(n);
        if (i >= 0 && (best < 0 || i < best)) best = i;
    }
    return best;
}

function firstSay(text) {
    const hits = [text.match(ZH_SAY), text.match(EN_SAY)].filter(Boolean);
    return hits.sort((a, b) => a.index - b.index)[0] || null;
}

/** 'm', 'f' or '' from a character or persona description. */
export function guessGender(text) {
    const t = String(text || '');
    // An explicit "性别：男", or "男，" right at the start where the card describes itself.
    const tag = t.match(/(?:性别|gender|sex)\s*[:：]?\s*(男|女|male|female|man|woman|m|f)(?![a-z])/i)
        || t.slice(0, 300).match(/(?:^|[，,、\s(（])(男|女)(?:性|生)?(?=[，,、。\s)）])/);
    const byTag = tag ? (/^(男|male|man|m)$/i.test(tag[1]) ? 'm' : 'f') : '';
    const m = (t.match(/他(?!们)|\b(?:he|him|his|himself)\b/gi) || []).length;
    const f = (t.match(/她(?!们)|\b(?:she|her|hers|herself)\b/gi) || []).length;
    const byWords = m >= 3 && m >= f * 2.5 ? 'm' : f >= 3 && f >= m * 2.5 ? 'f' : '';
    if (byTag && byWords && byTag !== byWords) return '';
    return byTag || byWords;
}

/**
 * Who the speaker words point at: the first name or pronoun in them.
 * A pronoun of the other gender than the character is someone else (the user's persona or an NPC);
 * those answers end in '?', because they rest on a guess of the genders.
 */
function whoIn(subject, names, genders) {
    const hits = [
        ['char', nameAt(subject, names.char)],
        ['user', nameAt(subject, names.user)],
        ['user', subject.search(SECOND_PERSON)],
        ['char', subject.search(THEY)],
        ['m', subject.search(HE)],
        ['f', subject.search(SHE)],
    ].filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]);
    if (!hits.length) return null;
    const who = hits[0][0];
    if (who !== 'm' && who !== 'f') return who;
    if (!genders?.char || who === genders.char) return 'char';
    return genders.user === who ? 'user?' : 'npc?';
}

/**
 * Decides who says the quote at text[start, end): 'char', 'npc' or 'user' (or 'npc?' / 'user?'
 * when only a pronoun's gender says so). Someone else only counts when the words next to the
 * quote point at them; a line with no clear speaker is the character's.
 * While streaming it returns 'wait' when the words right after the quote are not written yet.
 */
function speakerOf(text, start, end, names, streaming = false, genders = null) {
    const before = text.slice(Math.max(0, start - 240), start);
    const cut = lastMatch(before, /[\n。！？!?"”」』…]|\.(?=\s)/g);
    const pre = before.slice(cut ? cut.index + 1 : 0).trim();
    const after = text.slice(end, end + 240);
    const stop = after.search(/[\n。！？!?"“「『…]|\.(?=\s|$)/);
    const post = (stop >= 0 ? after.slice(0, stop) : after).replace(/^[\s,，、—–-]+/, '').trim();

    let clause = '';
    if (pre && (/[:：,，]\s*$/.test(pre) || firstSay(pre))) clause = pre;
    else if (streaming && stop < 0) return 'wait';
    else if (post && firstSay(post)) clause = post;
    else if (!pre && post) clause = post;
    if (!clause) return 'char';

    const verb = firstSay(clause);
    let subject = verb ? clause.slice(0, verb.index) : clause;
    // "said the bartender"
    if (verb && !/\p{L}/u.test(subject)) subject = clause.slice(verb.index + verb[0].length);
    subject = subject.replace(FILLER, '');
    if (!/\p{L}/u.test(subject)) return 'char';
    const who = whoIn(subject, names, genders);
    if (who) return who;
    return verb ? 'npc' : 'char';
}

/** Name parts to look for in the narration, e.g. "Lilith Blackwood (莉莉丝)" -> the full name and each part. */
export function nameParts(name) {
    const full = String(name || '').trim();
    if (!full) return [];
    const parts = full.split(/[\s·・,，/|()（）[\]【】]+/).filter((p) => p.length >= 2);
    return [...new Set([full, ...parts])];
}

const QUOTE_RE = /"([^"\n]{1,3000})"|“([^”]{1,3000})”|「([^」]{1,3000})」|『([^』]{1,3000})』/g;

function isSpeechTag(text) {
    if (text.includes('\n')) return false;
    return hasCjk(text) ? text.replace(/\s/g, '').length <= 12 : text.split(/\s+/).length <= 4;
}

/**
 * Splits one character reply into phone messages, in order:
 * every quoted line the character says becomes a voice message; everything else is narration,
 * including what other people (NPCs) say. A line the character says in Chinese becomes a voice
 * message with `zh` set and no English `text` yet: the chat screen has it turned into English.
 * `names`: { char: [...], user: [...] } to tell the character's lines from other people's.
 * `genders`: { char, user } as 'm' / 'f' / '', so "她说" is not the character's line when the
 * character is a man (it is the user's persona or an NPC). Ignored if it would leave no line at all.
 * `strict`: the rules ask for the character's lines in double quotes, so 「」 lines are narration
 * (unless the reply has no double-quoted lines at all).
 * `streaming`: the text is still being written, so only finished parts are returned
 * (closed quotes and the narration before them, or complete lines when there are no quotes).
 */
export function splitMessage(source, opts = {}) {
    const first = splitOnce(source, opts);
    // The genders are only a guess from the cards: if they leave the character no line at all, drop them.
    if (!opts.streaming && first.guessed && !first.segs.some((s) => s.t === 'voice')) {
        return splitOnce(source, { ...opts, genders: null }).segs;
    }
    return first.segs;
}

// A scene header such as 『星期四 - 2005 - 1月 - 13日 - 19:42 - 伦敦』 is not speech.
const isHeader = (inner) => /\d{1,2}[:：]\d{2}/.test(inner) && /[-|｜/]/.test(inner) || inner.split(/\s[-|｜·]\s/).length >= 3;

function splitOnce(source, { streaming = false, names = null, strict = false, genders = null } = {}) {
    let text = String(source || '').replace(/\r/g, '');
    let guessed = false;
    const who = { char: names?.char || [], user: names?.user || [] };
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
        const raw = inner.replace(/\*+/g, '').replace(/\s+/g, ' ').trim();
        if (mostlyEnglish(raw)) {
            const en = stripCjk(raw);
            out.push({ t: 'voice', text: en, src: en, gloss: cjkGloss(raw) });
        } else {
            out.push({ t: 'voice', text: '', src: raw, zh: raw, gloss: raw });
        }
    };

    const quotes = [...text.matchAll(QUOTE_RE)].filter((m) => /\p{L}/u.test(m[1] ?? m[2] ?? m[3] ?? m[4]));
    const hasDouble = quotes.some((m) => m[1] !== undefined || m[2] !== undefined);
    let last = 0;
    let settled = 0; // end of the text that is final while streaming
    for (const m of quotes) {
        const inner = m[1] ?? m[2] ?? m[3] ?? m[4];
        const corner = m[3] !== undefined || m[4] !== undefined;
        const end = m.index + m[0].length;
        if ((corner && strict && hasDouble) || isHeader(inner)) { settled = end; continue; }
        const speaker = speakerOf(text, m.index, end, who, streaming, genders);
        if (speaker === 'wait') { settled = m.index; break; }
        settled = end;
        if (speaker.endsWith('?')) guessed = true;
        if (speaker !== 'char') continue;
        pushNarr(text.slice(last, m.index));
        pushVoice(inner);
        last = end;
    }
    if (quotes.length) {
        pushNarr(text.slice(last, streaming ? Math.max(last, settled) : undefined));
    } else {
        if (streaming) {
            // A quote may still be open, or the last line unfinished: wait for more text.
            if (/["“「『]/.test(text)) return { segs: [], guessed };
            const cut = text.lastIndexOf('\n');
            if (cut < 0) return { segs: [], guessed };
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
    const segs = out.filter((s, i) => s.t === 'voice'
        ? !!(s.text || s.zh)
        : !(out[i - 1]?.t === 'voice' && out[i + 1]?.t === 'voice' && isSpeechTag(s.text)));
    return { segs, guessed };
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
