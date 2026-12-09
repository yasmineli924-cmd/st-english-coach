import { settings } from './settings.js';
import { whenIdle } from './util.js';

export class NoProfileError extends Error {
    constructor() {
        super('酒馆还没连上模型。先在酒馆的 API 连接里连上，查词、纠错、翻译才能用。');
        this.name = 'NoProfileError';
    }
}

const ctx = () => SillyTavern.getContext();

// The analysis requests go through SillyTavern's own chat-completion connection: same API, URL, key
// and proxy as the chat (the key never leaves SillyTavern's server), but the model can be a different one.

/** True when SillyTavern talks to a chat-completion API, where a separate analysis model can be used. */
export function isChatCompletion() {
    const c = ctx();
    return c.mainApi === 'openai' && !!c.chatCompletionSettings && !!c.ChatCompletionService;
}

/** The model SillyTavern chats with, if it is a chat-completion connection. */
export function chatModelName() {
    const c = ctx();
    if (c.mainApi !== 'openai') return '';
    try { return String(c.getChatCompletionModel?.() || ''); } catch { return ''; }
}

/** Identifies the current connection, so a fetched model list is only offered for the connection it came from. */
export function connectionKey() {
    const c = ctx();
    const cc = c.chatCompletionSettings;
    if (c.mainApi !== 'openai' || !cc) return String(c.mainApi || '');
    return [cc.chat_completion_source, cc.custom_url, cc.reverse_proxy].map((x) => x || '').join('|');
}

/** The model the analysis requests use. */
export function analysisModel() {
    if (!isChatCompletion()) return '';
    return String(settings().analysisModel || '').trim() || chatModelName();
}

/** True when there is a model to analyse with. */
export function hasProfile() {
    const c = ctx();
    if (c.onlineStatus === 'no_connection') return false;
    return isChatCompletion() || typeof c.generateRaw === 'function';
}

const stripThinking = (text) => String(text ?? '')
    .replace(/<(think|thinking|reasoning|thought)>[\s\S]*?<\/\1>/gi, '')
    .replace(/^[\s\S]*?<\/(think|thinking|reasoning|thought)>/i, '')
    .trim();

// SillyTavern's own request builder, so every API it supports is sent the same way as the chat.
let buildParams;
async function paramsBuilder() {
    if (buildParams === undefined) {
        try {
            const mod = await import(new URL('../../../../openai.js', import.meta.url).href);
            buildParams = typeof mod.createGenerationParameters === 'function' ? mod.createGenerationParameters : null;
        } catch (error) {
            console.warn('[English Coach] Could not load openai.js, using a basic request', error);
            buildParams = null;
        }
    }
    return buildParams;
}

const PROXY_SOURCES = ['claude', 'openai', 'mistralai', 'makersuite', 'vertexai', 'deepseek', 'xai', 'zai', 'moonshot'];
const CONNECTION_KEYS = [
    'custom_url', 'custom_include_body', 'custom_exclude_body', 'custom_include_headers',
    'azure_base_url', 'azure_deployment_name', 'azure_api_version',
    'vertexai_auth_mode', 'vertexai_region', 'vertexai_express_project_id',
    'zai_endpoint', 'siliconflow_endpoint', 'minimax_endpoint', 'pollinations_endpoint', 'workers_ai_account_id',
    'custom_prompt_post_processing', 'use_sysprompt',
];

/** Connection fields of the chat settings (used when SillyTavern's builder cannot be loaded). */
function connectionFields(cc) {
    const c = ctx();
    const sub = (v) => (typeof v === 'string' && c.substituteParams ? c.substituteParams(v) : v);
    const d = { chat_completion_source: cc.chat_completion_source };
    for (const k of CONNECTION_KEYS) {
        if (cc[k] !== undefined && cc[k] !== '') d[k] = sub(cc[k]);
    }
    if (cc.reverse_proxy && PROXY_SOURCES.includes(cc.chat_completion_source)) {
        d.reverse_proxy = cc.reverse_proxy;
        d.proxy_password = cc.proxy_password;
    }
    return d;
}

async function askChatCompletion(system, user, maxTokens) {
    const c = ctx();
    const cc = c.chatCompletionSettings;
    const model = analysisModel();
    const messages = [
        { role: 'system', content: system },
        { role: 'user', content: user },
    ];
    let data = null;
    const build = await paramsBuilder();
    if (build) {
        try {
            data = (await build(cc, model, 'quiet', messages))?.generate_data || null;
        } catch (error) {
            console.warn('[English Coach] createGenerationParameters failed', error);
        }
    }
    if (!data) data = { ...connectionFields(cc), temperature: 0.5 };
    // Reasoning models spend part of the budget on thinking, so never ask for too few tokens.
    const tokens = Math.max(maxTokens, 2000);
    Object.assign(data, {
        model, messages, stream: false, max_tokens: tokens,
        n: undefined, logit_bias: undefined, logprobs: undefined, stop: undefined, json_schema: undefined,
        include_reasoning: false, enable_web_search: false, request_images: false,
    });
    if (data.max_completion_tokens !== undefined) data.max_completion_tokens = tokens;
    if (typeof data.temperature === 'number') data.temperature = Math.min(data.temperature, 0.7);
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    const result = await c.ChatCompletionService.sendRequest(data, true);
    return typeof result === 'string' ? result : (result?.content ?? '');
}

/** Sends one standalone request (no chat history) and returns the reply text. */
export async function ask(system, user, maxTokens = 800) {
    if (!hasProfile()) throw new NoProfileError();
    let text = '';
    if (isChatCompletion()) {
        text = await askChatCompletion(system, user, maxTokens);
    } else {
        // Text-completion APIs: use the chat model itself, after the character's reply is done.
        await whenIdle();
        text = await ctx().generateRaw({ systemPrompt: system, prompt: user, responseLength: maxTokens, trimNames: false });
    }
    text = stripThinking(text);
    if (!text) throw new Error('模型返回了空内容');
    return text;
}

// ---------- Model list ----------

const SELECT_FOR = { makersuite: 'google' };

/** Models SillyTavern already lists for the current source in its own API panel. */
function modelsInPage(source) {
    const sel = document.getElementById(`model_${SELECT_FOR[source] || source}_select`);
    if (!sel) return [];
    return [...sel.querySelectorAll('option')].map((o) => o.value).filter(Boolean);
}

/** Asks SillyTavern's server for the models of the chat connection (same URL and key). */
export async function listModels() {
    if (!isChatCompletion()) throw new Error('酒馆现在连的不是「聊天补全」类型的 API，只能用聊天的模型');
    const c = ctx();
    const cc = c.chatCompletionSettings;
    const source = cc.chat_completion_source;
    const found = new Set(modelsInPage(source));
    const body = connectionFields(cc);
    let failed = null;
    try {
        const res = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify(body),
            cache: 'no-cache',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const arr = [json?.data, json?.data?.data, json?.models].find(Array.isArray) || [];
        for (const x of arr) {
            const id = typeof x === 'string' ? x : (x?.id || x?.name || x?.model || '');
            if (id) found.add(String(id).replace(/^models\//, ''));
        }
    } catch (error) {
        failed = error;
    }
    const list = [...found].sort((a, b) => a.localeCompare(b));
    if (!list.length) throw new Error(`没拉到模型列表${failed ? `（${failed.message}）` : ''}，可以直接手填模型名`);
    return list;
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
    english: {
        system: '[EC:english] A role-play character says the line below in Chinese. Rewrite it as what the character would say in natural spoken English, '
            + 'with everyday words that a Chinese learner at about IELTS 5.5 can follow. Keep the meaning, tone and names. '
            + 'Output only the English line, without quotes or notes.',
        user: (zh, name) => `${name ? `Character: ${name}\n` : ''}Line: ${zh}`,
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
