import { settings } from './settings.js';

export class NoProfileError extends Error {
    constructor() {
        super('Choose an analysis connection profile first (Extensions → English Coach).');
        this.name = 'NoProfileError';
    }
}

export function hasProfile() {
    const s = settings();
    if (!s.profileId) return false;
    const profiles = SillyTavern.getContext().extensionSettings?.connectionManager?.profiles || [];
    return profiles.some((p) => p.id === s.profileId);
}

/** Sends one request to the user's analysis connection profile and returns the reply text. */
export async function ask(system, user, maxTokens = 800) {
    if (!hasProfile()) throw new NoProfileError();
    const ctx = SillyTavern.getContext();
    const service = ctx.ConnectionManagerRequestService;
    if (!service) throw new Error('Connection Manager is not available in this SillyTavern build.');
    const result = await service.sendRequest(
        settings().profileId,
        [
            { role: 'system', content: system },
            { role: 'user', content: user },
        ],
        maxTokens,
        { stream: false, extractData: true, includePreset: false, includeInstruct: true },
    );
    const text = typeof result === 'string' ? result : (result?.content ?? '');
    if (!String(text).trim()) throw new Error('The analysis model returned an empty reply.');
    return String(text);
}

/** Pulls the first JSON object out of a model reply (tolerates ```json fences and extra prose). */
export function parseJson(text) {
    const cleaned = String(text).replace(/```(?:json)?/gi, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('The analysis model did not return JSON.');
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
};
