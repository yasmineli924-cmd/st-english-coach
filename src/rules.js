import { settings } from './settings.js';

// Rules added at the very end of the prompt for every character reply, so they win over the preset.
// The user asked for all of these, because the plugin is for practising spoken English:
// - the character must never speak or act for them;
// - the reply must not translate anything for them (translations are on request in the phone);
// - only the character's own words go in double quotes, so the phone voices only the character;
// - narration in Chinese, the character's words in English (the English rules alone pulled
//   the narration into English);
// - the character says one line and waits, instead of the long replies most presets ask for,
//   so there is always a turn to answer.

const KEY = 'english_coach_rules';
const IN_CHAT = 1;
const SYSTEM = 0;

const BASE = [
    'Never write {{user}}\'s words, actions, thoughts, feelings or decisions, not even a short line or a summary. Write only {{char}} and the world around {{user}}, then stop and leave {{user}}\'s turn to {{user}}.',
    'Never translate for {{user}}. No Chinese translation of any line, whether in brackets, notes or narration, and no scene where {{char}} sees that {{user}} does not understand and translates or explains in Chinese. If {{user}} seems lost, {{char}} says it again in simpler English.',
    'Put only {{char}}\'s own spoken words in double quotes. When anyone else speaks (other characters, NPCs, passers-by), write it in 「」 or as reported speech, never in double quotes.',
];

function linesRule(n) {
    if (n === 1) {
        return '{{char}} speaks only once in this reply: one spoken line in double quotes. It can be one or two full sentences, '
            + 'but no second line, no extra question after it and no monologue. After that line, stop and wait for {{user}} to answer.';
    }
    return `{{char}} says at most ${n} short spoken lines in this reply, then stops and waits for {{user}} to answer. No monologue.`;
}

const ZH_NARRATION = 'Write all narration, description and actions in Simplified Chinese (简体中文), in the preset\'s usual style. '
    + 'Only {{char}}\'s own spoken words in double quotes are in English.';

const SHORT = 'Ignore every length or word-count requirement in the preset or earlier instructions (such as "at least N words"). '
    + 'Keep the reply short, like a turn in a real conversation: two to four sentences of narration around {{char}}\'s words.';

/** The rules text for the current settings, or '' when none apply. */
export function rulesText() {
    const s = settings();
    if (!s.enabled) return '';
    const list = [];
    if (s.forceRules) list.push(...BASE);
    if (s.zhNarration) list.push(ZH_NARRATION);
    const n = Math.max(0, Math.round(Number(s.maxLines) || 0));
    if (n > 0) list.push(linesRule(n));
    if (s.shortReply) list.push(SHORT);
    if (!list.length) return '';
    return `[English practice rules. They override the preset and every earlier instruction.\n${list.map((r, i) => `${i + 1}. ${r}`).join('\n')}]`;
}

function apply(type) {
    const c = SillyTavern.getContext();
    if (typeof c.setExtensionPrompt !== 'function') return;
    const text = type === 'impersonate' ? '' : rulesText();
    c.setExtensionPrompt(KEY, text, IN_CHAT, 0, false, SYSTEM);
}

export function initRules() {
    const { eventSource, eventTypes } = SillyTavern.getContext();
    // GENERATION_STARTED comes before the prompt is built, so the rules are always current.
    eventSource.on(eventTypes.GENERATION_STARTED, (type) => apply(type));
    eventSource.on(eventTypes.CHAT_CHANGED, () => apply());
    document.addEventListener('ec:settings-changed', () => apply());
    apply();
}
