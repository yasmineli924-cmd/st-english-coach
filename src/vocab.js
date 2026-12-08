import { addStat, data, save } from './settings.js';
import { ask, enqueue, hasProfile, parseJson, PROMPTS, NoProfileError } from './llm.js';
import { escapeHtml, errorText, normWord, splitSentences, stripCjk, uid, wordPattern } from './util.js';

const MAX_EXAMPLES = 8;
const changed = () => document.dispatchEvent(new CustomEvent('ec:notebook-changed'));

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

/** Saves a word or phrase with the sentence it came from. Returns { word, isNew }. */
export function addWord(text, sentence) {
    const ctx = SillyTavern.getContext();
    const existing = findWord(text);
    if (existing) {
        addExample(existing, sentence);
        save();
        changed();
        return { word: existing, isNew: false };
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
    addStat('saved');
    save();
    changed();
    defineWord(word);
    return { word, isNew: true };
}

export function deleteWord(id) {
    const d = data();
    d.words = d.words.filter((w) => w.id !== id);
    save();
    changed();
}

export function defineWord(word) {
    word.status = 'pending';
    if (!hasProfile()) return Promise.resolve();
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
        changed();
    });
}

export function retryPending() {
    const list = data().words.filter((w) => w.status !== 'ok');
    list.forEach((w) => defineWord(w));
    return list.length;
}

/** Records later appearances of saved words in a new character message (no mark in the chat). */
export function trackEncounters(text) {
    const words = data().words;
    if (!words.length || !text) return;
    const sentences = splitSentences(stripCjk(text));
    let hit = false;
    for (const w of words) {
        const forms = [w.text, w.lemma].filter(Boolean);
        let re;
        try {
            re = new RegExp(`\\b(?:${forms.map(wordPattern).join('|')})\\b`, 'i');
        } catch {
            continue;
        }
        const found = sentences.find((s) => re.test(s));
        if (!found) continue;
        w.seen = (w.seen || 0) + 1;
        w.lastSeen = Date.now();
        addExample(w, found);
        hit = true;
    }
    if (hit) save();
}

/** The sentence with the word in bold. */
export function wordHtml(text, sentence) {
    const safe = escapeHtml(sentence || '');
    if (!text) return safe;
    try {
        const re = new RegExp(`\\b(${wordPattern(text)})\\b`, 'i');
        return safe.replace(re, '<b>$1</b>');
    } catch {
        return safe;
    }
}
