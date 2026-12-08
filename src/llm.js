import { settings } from './settings.js';
import { whenIdle } from './util.js';

export class NoProfileError extends Error {
    constructor() {
        super('酒馆还没连上模型。先在酒馆的 API 连接里连上，查词、纠错、翻译才能用。');
        this.name = 'NoProfileError';
    }
}

/** The connection profile picked in the settings, if it still exists; otherwise the chat model is used. */
function chosenProfile() {
    const id = settings().profileId;
    if (!id) return null;
    const ctx = SillyTavern.getContext();
    if (!ctx.ConnectionManagerRequestService) return null;
    const profiles = ctx.extensionSettings?.connectionManager?.profiles || [];
    return profiles.find((p) => p.id === id) || null;
}

/** True when there is a model to analyse with: the chosen profile, or else the model SillyTavern chats with. */
export function hasProfile() {
    if (chosenProfile()) return true;
    const ctx = SillyTavern.getContext();
    return typeof ctx.generateRaw === 'function' && ctx.onlineStatus !== 'no_connection';
}

const stripThinking = (text) => String(text ?? '').replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '').trim();

/** Sends one standalone request (no chat history) and returns the reply text. */
export async function ask(system, user, maxTokens = 800) {
    if (!hasProfile()) throw new NoProfileError();
    const ctx = SillyTavern.getContext();
    const profile = chosenProfile();
    let text = '';
    if (profile) {
        const result = await ctx.ConnectionManagerRequestService.sendRequest(
            profile.id,
            [
                { role: 'system', content: system },
                { role: 'user', content: user },
            ],
            maxTokens,
            { stream: false, extractData: true, includePreset: false, includeInstruct: true },
        );
        text = typeof result === 'string' ? result : (result?.content ?? '');
    } else {
        // Same model as the chat. Wait until the character's reply is done so the two never overlap.
        await whenIdle();
        text = await ctx.generateRaw({ systemPrompt: system, prompt: user, responseLength: maxTokens, trimNames: false });
    }
    text = stripThinking(text);
    if (!text) throw new Error('模型返回了空内容');
    return text;
}

/** Pulls the first JSON object out of a model reply (tolerates ```json fences and extra prose). */
export function parseJson(text) {
    const cleaned = String(text).replace(/```(?:json)?/gi, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('模型没有按格式返回，再试一次');
    return JSON.parse(cleaned.slice(start, end + 1));
}

// Background jobs run one at a time so a burst of saved words does not flood the API.
let chain = Promise.resolve();
export function enqueue(job) {
    const run = chain.then(job, job);
    chain = run.catch(() => { });
    return run;
}

// ---------- Prompts ----------

export const PROMPTS = {
    define: {
        system: '[EC:define] You are a bilingual English–Chinese dictionary for a Chinese learner of English (about 4,500 known words). '
            + 'Explain the word or phrase as it is used in the given sentence. Reply with one JSON object only, no markdown.',
        user: (text, sentence) => `Word or phrase: "${text}"\nSentence: "${sentence}"\n\n`
            + 'Return JSON with these keys:\n'
            + '"lemma": dictionary form (for a phrase, its dictionary form),\n'
            + '"ipa": American IPA of the lemma, with slashes,\n'
            + '"pos": part of speech, short (n. / v. / adj. / adv. / phrase / idiom ...),\n'
            + '"zh": the Simplified Chinese meaning that fits THIS sentence, short,\n'
            + '"zh_more": other common Chinese meanings, short, or "",\n'
            + '"en": a simple English explanation in at most 20 words,\n'
            + '"note": one short Chinese note on usage or collocation in this sentence, or "".',
    },
    check: {
        system: '[EC:check] You are an English teacher checking one line a Chinese learner said in a spoken English conversation. '
            + 'The line may come from speech recognition, so a word that does not fit the context may be a mispronunciation. '
            + 'Ignore capitalization, punctuation, and casual style that native speakers also use. '
            + 'Report only real mistakes: grammar, tense, articles, prepositions, word choice, collocation, word order, missing words, '
            + 'unnatural phrasing, or a likely mispronounced word. Reply with one JSON object only.',
        user: (prev, said, charName) => `${prev ? `${charName || 'Partner'} said before: "${prev}"\n` : ''}Learner said: "${said}"\n\n`
            + 'Return JSON: {"errors":[{"wrong":"the exact wrong fragment from the learner\'s line",'
            + '"right":"the corrected fragment","type":"grammar | tense | article | preposition | word choice | collocation | word order | missing word | naturalness | pronunciation?",'
            + '"point":"语法点名称（简体中文，简短）","explain":"简体中文说明为什么错、怎么改（60字以内）"}],'
            + '"corrected":"the whole line in natural correct English"}\n'
            + 'If there is no real mistake, return {"errors":[],"corrected":""}.',
    },
    report: {
        system: '[EC:report] You are an English teacher writing a short progress note in Simplified Chinese for a Chinese university student '
            + 'who is practicing everyday spoken English through role-play conversations. Use Markdown.',
        user: (list, stats, previous) => 'Mistakes since the last note (wrong → right | type | grammar point):\n'
            + `${list}\n\nAll-time counts by type: ${stats}\n`
            + `${previous ? `\nThe previous note said:\n${previous}\n` : ''}`
            + '\nWrite these sections in Simplified Chinese:\n'
            + '## 常犯错误 — group the mistakes into habits, with counts and one real example each;\n'
            + '## 语法点梳理 — explain each grammar point briefly with two correct English examples;\n'
            + '## 需要注意 — 3 to 5 concrete things to watch when speaking (say whether a habit is improving compared with the previous note);\n'
            + '## 练习 — 5 short English sentences to say aloud that use the corrected forms, each followed by its Chinese meaning in brackets.',
    },
    translate: {
        system: '[EC:translate] Translate the English text into natural Simplified Chinese. Keep the paragraph breaks. Output only the translation.',
        user: (text) => text,
    },
    quiz: {
        system: '[EC:quiz] You write a short listening and vocabulary quiz for a Chinese university student (about 4,500 English words) '
            + 'who just had this conversation. Use only the given lines and words. Reply with one JSON object only, no markdown.',
        user: (lines, words, count) => [
            'Lines the student heard (numbered):',
            lines,
            '',
            words ? `Words the student saved (word — meaning):\n${words}\n` : '',
            `Make ${count} questions. Question types:`,
            '- {"type":"listen-choose","line":N,"options":[4 English sentences: line N exactly, then 3 that sound almost the same but differ in one or two words]}',
            '- {"type":"listen-blank","line":N,"blank":"one useful word copied exactly from line N","options":[that word, then 3 words that sound or look similar]}',
            '- {"type":"listen-meaning","line":N,"options":[4 short Simplified Chinese meanings of line N; the first is correct]}',
            '- {"type":"en2zh","word":"a saved word or a useful phrase from the lines","line":N,"options":[4 short Simplified Chinese meanings as used in line N; the first is correct]}',
            '- {"type":"zh2en","zh":"Simplified Chinese meaning","options":[4 English words or phrases; the first is correct]}',
            'The correct option is always first. Prefer short lines (3 to 14 words) and words a 4,500-word learner may not know. '
                + 'Give every question an "alt": a question of a different type that tests the same line or word. '
                + 'Return {"questions":[{...,"alt":{...}}]}.',
        ].join('\n'),
    },
};
