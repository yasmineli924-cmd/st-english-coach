import { data, save, settings } from './settings.js';
import { ask, enqueue, hasProfile, parseJson, PROMPTS } from './llm.js';
import { consumeVoiceFlag } from './asr.js';
import { cleanRaw, errorText, hash, hasLatin, notify, persistChat, stripCjk, uid } from './util.js';

const ctx = () => SillyTavern.getContext();
const emit = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));

/** Message ids (in the open chat) whose check is still running. */
export const checking = new Set();

const TYPE_ZH = {
    grammar: '语法', tense: '时态', article: '冠词', preposition: '介词', 'word choice': '用词', collocation: '搭配',
    'word order': '语序', 'missing word': '漏词', naturalness: '不够地道', pronunciation: '可能发音不准', 'pronunciation?': '可能发音不准',
};
export function typeLabel(type) {
    const t = String(type || '').trim().toLowerCase();
    return TYPE_ZH[t] || type || '其他';
}

function plain(text) {
    return stripCjk(cleanRaw(text)).replace(/\s+/g, ' ').trim();
}

export function checkable(text) {
    const s = plain(text);
    return !!s && !s.startsWith('/') && hasLatin(s) && s.split(' ').length >= 2;
}

/** The saved check of a user message, if it still matches the message text. */
export function checkResult(msg) {
    const r = msg?.extra?.ec_chk;
    return r && r.h === hash(String(msg.mes || '')) ? r : null;
}

function previousCharacterLine(chat, mesId) {
    for (let i = mesId - 1; i >= 0; i--) {
        const m = chat[i];
        if (m && !m.is_user && !m.is_system) return plain(m.mes).slice(-500);
    }
    return '';
}

export async function checkMessage(mesId, voice = false) {
    const c = ctx();
    const msg = c.chat[mesId];
    if (!msg?.is_user || !checkable(msg.mes) || !hasProfile()) return;
    const said = plain(msg.mes);
    const chatId = c.getCurrentChatId?.();
    const prev = previousCharacterLine(c.chat, mesId);
    const charName = c.name2;
    checking.add(mesId);
    emit('ec:check', { mesId });
    await enqueue(async () => {
        try {
            const reply = await ask(PROMPTS.check.system, PROMPTS.check.user(prev, said, charName), 700);
            const result = parseJson(reply);
            const errors = (Array.isArray(result.errors) ? result.errors : [])
                .filter((e) => e && (e.wrong || e.right))
                .map((e) => ({
                    wrong: String(e.wrong || ''),
                    right: String(e.right || ''),
                    type: String(e.type || ''),
                    point: String(e.point || ''),
                    explain: String(e.explain || ''),
                }));
            const corrected = String(result.corrected || '');
            const d = data();
            d.checked = (d.checked || 0) + 1;
            for (const e of errors) d.mistakes.unshift({ id: uid(), at: Date.now(), said, voice, corrected, ...e });
            d.sinceReport = (d.sinceReport || 0) + errors.length;
            save();
            msg.extra = msg.extra || {};
            msg.extra.ec_chk = { h: hash(String(msg.mes || '')), errs: errors, corrected };
            if (ctx().getCurrentChatId?.() === chatId) persistChat();
            emit('ec:notebook-changed');
            const every = Number(settings().reportEvery) || 0;
            if (every > 0 && d.sinceReport >= every) generateReport({ auto: true });
        } catch (error) {
            console.warn('[English Coach] check failed', error);
        } finally {
            checking.delete(mesId);
            emit('ec:check', { mesId });
        }
    });
}

export function deleteMistake(id) {
    const d = data();
    d.mistakes = d.mistakes.filter((m) => m.id !== id);
    save();
}

let reportRunning = false;
export const isReportRunning = () => reportRunning;

export async function generateReport({ auto = false } = {}) {
    if (reportRunning) return;
    const d = data();
    const lastAt = d.reports[0]?.at || 0;
    const recent = d.mistakes.filter((m) => m.at > lastAt).slice(0, 80);
    if (!recent.length) {
        if (!auto) notify('上次总结之后还没有新的错误');
        return;
    }
    if (!hasProfile()) {
        if (!auto) notify('先在设置里选一个分析用的模型', 'warning');
        return;
    }
    reportRunning = true;
    emit('ec:notebook-changed');
    if (!auto) notify('正在写总结…');
    try {
        const list = recent.map((m) => `- ${m.wrong} → ${m.right} | ${m.type} | ${m.point}`).join('\n');
        const counts = {};
        for (const m of d.mistakes) counts[m.type || 'other'] = (counts[m.type || 'other'] || 0) + 1;
        const stats = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ');
        const previous = (d.reports[0]?.md || '').slice(0, 1500);
        const md = await enqueue(() => ask(PROMPTS.report.system, PROMPTS.report.user(list, stats, previous), 2000));
        d.reports.unshift({ id: uid(), at: Date.now(), md: md.trim(), count: recent.length });
        d.sinceReport = 0;
        save();
        notify('纠错本里有一份新的总结', 'success');
    } catch (error) {
        notify(errorText(error), 'error');
    } finally {
        reportRunning = false;
        emit('ec:notebook-changed');
    }
}

export function initMistakes() {
    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.MESSAGE_SENT, (id) => {
        const mesId = Number(id);
        const voice = consumeVoiceFlag();
        const msg = ctx().chat[mesId];
        if (voice && msg) {
            msg.extra = msg.extra || {};
            msg.extra.ec_voice = true;
        }
        if (settings().enabled && settings().analyzeMessages) checkMessage(mesId, voice);
    });
    eventSource.on(eventTypes.CHAT_CHANGED, () => checking.clear());
}
