// Character ranges treated as "Chinese" (CJK ideographs, kana, CJK and full-width punctuation).
export const CJK_CLASS = '\\u2E80-\\u2FDF\\u3000-\\u303F\\u3040-\\u30FF\\u3100-\\u312F\\u31A0-\\u31BF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uFE30-\\uFE4F\\uFF00-\\uFFEF';
const CJK_TEST = new RegExp(`[${CJK_CLASS}]`);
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

/**
 * Picks the text to read aloud.
 * mode 'quotes': only dialogue inside quotation marks; if the message has no quotes at all,
 * falls back to the whole message without *actions*.
 */
export function extractSpeech(text, mode = 'quotes') {
    const source = String(text || '').replace(/\r/g, '');
    if (mode === 'quotes') {
        const re = /"([^"\n]{1,3000})"|“([^”]{1,3000})”|「([^」]{1,3000})」|『([^』]{1,3000})』/g;
        const parts = [];
        let found = false;
        let m;
        while ((m = re.exec(source))) {
            found = true;
            parts.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
        }
        if (found) {
            return parts.map(stripCjk).filter(hasLatin).join(' ').replace(/\s+/g, ' ').trim();
        }
    }
    return source
        .replace(/\*[^*\n]+\*/g, ' ')
        .split(/\n+/)
        .map(stripCjk)
        .filter(hasLatin)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Visible text of a rendered message, with line breaks, without code/details/our own widgets. */
export function renderedText(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone.querySelectorAll('pre, code, style, script, iframe, details, .ec-skip, .ec-translation, .ec-bar').forEach((n) => n.remove());
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;opacity:0;pointer-events:none;';
    clone.style.display = 'block';
    host.appendChild(clone);
    document.body.appendChild(host);
    const text = clone.innerText || clone.textContent || '';
    host.remove();
    return text;
}

export function splitSentences(text) {
    return (String(text || '').match(/[^.!?…\n]+[.!?…]+["”’)\]]*|[^.!?…\n]+/g) || [])
        .map((s) => s.trim())
        .filter(Boolean);
}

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

export function toast(message, type = 'info') {
    const fn = globalThis.toastr?.[type] ?? globalThis.toastr?.info;
    if (fn) fn(message, 'English Coach', { timeOut: type === 'error' ? 6000 : 2500, preventDuplicates: true });
    else console.log('[English Coach]', message);
}

export function errorText(error) {
    if (!error) return 'Unknown error';
    let msg = error.message || String(error);
    if (error.cause?.message) msg += ` (${error.cause.message})`;
    return msg;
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
