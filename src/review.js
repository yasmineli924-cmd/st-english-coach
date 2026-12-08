import { data, save } from './settings.js';
import { ask, enqueue, hasProfile, parseJson, PROMPTS } from './llm.js';
import { escapeRegex, normWord, shuffle } from './util.js';

const DAY = 24 * 60 * 60 * 1000;
const BOX_DAYS = [0, 1, 2, 4, 7, 15, 30, 60];

// ---------- Spaced repetition ----------

export function reviewable() {
    return data().words.filter((w) => w.status === 'ok' && w.info?.zh);
}

export function isDue(w) {
    return w.status === 'ok' && !!w.info?.zh && (w.srs?.due || 0) <= Date.now();
}

export function dueWords() {
    return reviewable().filter(isDue).sort((a, b) => (a.srs?.due || 0) - (b.srs?.due || 0));
}

export function grade(word, known) {
    if (!word) return;
    word.srs = word.srs || { box: 0, due: 0 };
    if (known) {
        word.srs.box = Math.min(word.srs.box + 1, BOX_DAYS.length - 1);
        word.srs.due = Date.now() + BOX_DAYS[word.srs.box] * DAY;
    } else {
        word.srs.box = 0;
        word.srs.due = Date.now();
    }
    save();
}

// ---------- Questions ----------
// A question: { type, audio?, text?, word?, sentence?, zh?, options: [...], answer: 0, alt?, wordId? }
// Types: listen-choose, listen-blank, listen-meaning, en2zh, zh2en.

function othersWith(pool, self, label, n) {
    const seen = new Set([normWord(label(self))]);
    const out = [];
    for (const x of shuffle(pool)) {
        if (out.length >= n) break;
        const l = label(x);
        if (!l || seen.has(normWord(l))) continue;
        seen.add(normWord(l));
        out.push(l);
    }
    return out;
}

function wordQuestionSet(w, pool, mainType) {
    const zhOpts = [w.info.zh, ...othersWith(pool, w, (x) => x.info?.zh, 3)];
    const enOpts = [w.text, ...othersWith(pool, w, (x) => x.text, 3)];
    const make = {
        en2zh: { type: 'en2zh', word: w.text, sentence: w.sentence, options: zhOpts, answer: 0, wordId: w.id },
        zh2en: { type: 'zh2en', zh: w.info.zh, options: enOpts, answer: 0, wordId: w.id },
        'listen-meaning': { type: 'listen-meaning', audio: w.text, options: zhOpts, answer: 0, wordId: w.id },
    };
    const main = make[mainType];
    return { ...main, alt: mainType === 'zh2en' ? make.en2zh : make.zh2en };
}

/** Questions for a notebook round: due words first, then others. */
export function wordQuestions(limit = 8) {
    const pool = reviewable();
    if (pool.length < 4) return [];
    const due = dueWords();
    const picked = [...due, ...shuffle(pool.filter((w) => !due.includes(w)))].slice(0, limit);
    const types = ['en2zh', 'listen-meaning', 'zh2en'];
    return shuffle(picked).map((w, i) => wordQuestionSet(w, pool, types[i % types.length]));
}

const STOP = new Set(('the a an and or but so to of in on at for with from by about into over after before this that these those '
    + 'there their they them then than what when where which while who whom whose will would could should shall have has had '
    + 'just like your yours you are was were been being does did done doing very really some more most much many such only '
    + 'also even still well here okay yeah gonna wanna it\'s i\'m don\'t can\'t won\'t that\'s you\'re').split(/\s+/));

function contentWords(line) {
    return (line.match(/[A-Za-z][A-Za-z']{3,}/g) || []).filter((w) => !STOP.has(w.toLowerCase()));
}

function blankQuestion(line, vocabulary) {
    const cands = contentWords(line).sort((a, b) => b.length - a.length);
    const target = cands[0];
    if (!target) return null;
    const distract = shuffle(vocabulary.filter((w) => w !== target.toLowerCase())).slice(0, 3);
    if (distract.length < 2) return null;
    return {
        type: 'listen-blank',
        audio: line,
        text: line.replace(new RegExp(`\\b${escapeRegex(target)}\\b`), '____'),
        options: [target, ...distract],
        answer: 0,
    };
}

function localChatQuestions(lines, words, count) {
    const vocabulary = [...new Set(lines.flatMap(contentWords).map((w) => w.toLowerCase()))];
    const shortLines = lines.filter((l) => {
        const n = l.split(/\s+/).length;
        return n >= 3 && n <= 16;
    });
    const source = shortLines.length >= 2 ? shortLines : lines;
    const out = [];
    const pool = reviewable();
    const wordQs = words.filter((w) => w.info?.zh && pool.length >= 4)
        .map((w, i) => wordQuestionSet(w, pool, i % 2 ? 'zh2en' : 'en2zh'));
    const listenCount = Math.max(count - Math.min(wordQs.length, Math.floor(count / 2)), 0);
    for (const line of shuffle(source)) {
        if (out.length >= listenCount) break;
        const others = shuffle(lines.filter((l) => l !== line)).slice(0, 3);
        const blank = blankQuestion(line, vocabulary);
        if (others.length >= 2) {
            const choose = { type: 'listen-choose', audio: line, options: [line, ...others], answer: 0 };
            out.push(blank ? { ...choose, alt: blank } : choose);
        } else if (blank) {
            out.push(blank);
        }
    }
    out.push(...wordQs.slice(0, count - out.length));
    return shuffle(out);
}

function cleanOptions(correct, options) {
    const seen = new Set([normWord(correct)]);
    const rest = [];
    for (const o of options) {
        const s = String(o ?? '').trim();
        if (!s || seen.has(normWord(s))) continue;
        seen.add(normWord(s));
        rest.push(s);
    }
    return [correct, ...rest].slice(0, 4);
}

function normQuestion(q, lines, words) {
    if (!q || typeof q !== 'object' || !Array.isArray(q.options)) return null;
    const type = String(q.type || '');
    const line = lines[Number(q.line) - 1] || '';
    const first = String(q.options[0] ?? '').trim();
    const linkWord = (text) => words.find((w) => normWord(w.text) === normWord(text) || normWord(w.lemma) === normWord(text))?.id;
    let out = null;
    if (type === 'listen-choose' && line) {
        out = { type, audio: line, options: cleanOptions(line, q.options.slice(1)) };
    } else if (type === 'listen-blank' && line) {
        const blank = String(q.blank || first).trim();
        const re = new RegExp(`\\b${escapeRegex(blank)}\\b`, 'i');
        if (blank && re.test(line)) out = { type, audio: line, text: line.replace(re, '____'), options: cleanOptions(blank, q.options.slice(1)) };
    } else if (type === 'listen-meaning' && line && first) {
        out = { type, audio: line, options: cleanOptions(first, q.options.slice(1)) };
    } else if (type === 'en2zh' && q.word && first) {
        out = { type, word: String(q.word).trim(), sentence: line, options: cleanOptions(first, q.options.slice(1)), wordId: linkWord(q.word) };
    } else if (type === 'zh2en' && q.zh && first) {
        out = { type, zh: String(q.zh).trim(), options: cleanOptions(first, q.options.slice(1)), wordId: linkWord(first) };
    }
    if (!out || out.options.length < 3) return null;
    out.answer = 0;
    return out;
}

async function llmChatQuestions(lines, words, count) {
    const numbered = lines.slice(0, 40).map((l, i) => `${i + 1}. ${l.slice(0, 220)}`).join('\n');
    const wordList = words.filter((w) => w.info?.zh).slice(0, 12).map((w) => `- ${w.text} — ${w.info.zh}`).join('\n');
    const reply = await enqueue(() => ask(PROMPTS.quiz.system, PROMPTS.quiz.user(numbered, wordList, count), 2500));
    const parsed = parseJson(reply);
    const list = Array.isArray(parsed.questions) ? parsed.questions : [];
    return list.map((q) => {
        const main = normQuestion(q, lines, words);
        if (!main) return null;
        const alt = normQuestion(q.alt, lines, words);
        if (alt && alt.type !== main.type) main.alt = alt;
        return main;
    }).filter(Boolean).slice(0, count);
}

/** Questions for a chat level, made from the lines heard in that level and the words saved from them. */
export async function chatQuestions(lines, words, count = 6) {
    if (hasProfile() && lines.length >= 2) {
        try {
            const qs = await llmChatQuestions(lines, words, count);
            if (qs.length >= Math.min(3, count)) return { questions: qs, source: 'model' };
        } catch (error) {
            console.warn('[English Coach] quiz generation failed, using local questions', error);
        }
    }
    return { questions: localChatQuestions(lines, words, count), source: 'local' };
}
