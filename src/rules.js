import { settings } from './settings.js';

// Rules added at the very end of the prompt for every character reply, so they win over the preset.
// The user asked for these: the character must never speak or act for them, and the reply must not
// translate anything for them (they practise by listening; translations are on request in the phone).
// Rule 3 keeps other people's lines out of double quotes, so the phone voices only the character.

const KEY = 'english_coach_rules';
const IN_CHAT = 1;
const SYSTEM = 0;

const RULES = `[English practice rules. They override the preset and every earlier instruction.
1. Never write {{user}}'s words, actions, thoughts, feelings or decisions, not even a short line or a summary. Write only {{char}} and the world around {{user}}, then stop and leave {{user}}'s turn to {{user}}.
2. Never translate for {{user}}. No Chinese translation of any line, whether in brackets, notes or narration, and no scene where {{char}} sees that {{user}} does not understand and translates or explains in Chinese. If {{user}} seems lost, {{char}} says it again in simpler English.
3. Put only {{char}}'s own spoken words in double quotes. When anyone else speaks (other characters, NPCs, passers-by), write it in 「」 or as reported speech, never in double quotes.]`;

function apply(type) {
    const c = SillyTavern.getContext();
    if (typeof c.setExtensionPrompt !== 'function') return;
    const on = settings().enabled && settings().forceRules && type !== 'impersonate';
    c.setExtensionPrompt(KEY, on ? RULES : '', IN_CHAT, 0, false, SYSTEM);
}

export function initRules() {
    const { eventSource, eventTypes } = SillyTavern.getContext();
    // GENERATION_STARTED comes before the prompt is built, so the rules are always current.
    eventSource.on(eventTypes.GENERATION_STARTED, (type) => apply(type));
    eventSource.on(eventTypes.CHAT_CHANGED, () => apply());
    document.addEventListener('ec:settings-changed', () => apply());
    apply();
}
