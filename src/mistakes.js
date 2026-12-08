import { data, save, settings } from './settings.js';
import { ask, enqueue, hasProfile, parseJson, PROMPTS } from './llm.js';
import { consumeVoiceFlag } from './asr.js';
import { errorText, hasLatin, stripCjk, toast, uid } from './util.js';

const ctx = () => SillyTavern.getContext();

function plain(text) {
    return stripCjk(String(text || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/```[\s\S]*?```/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
}

function previousCharacterLine(mesId) {
    const chat = ctx().chat;
    for (let i = mesId - 1; i >= 0; i--) {
        const m = chat[i];
        if (m && !m.is_user && !m.is_system) return plain(m.mes).slice(-500);
    }
    return '';
}

export async function checkMessage(mesId) {
    const msg = ctx().chat[mesId];
    const voice = consumeVoiceFlag();
    if (!msg?.is_user) return;
    const said = plain(msg.mes);
    if (!said || said.startsWith('/') || !hasLatin(said) || said.split(' ').length < 2) return;
    if (!hasProfile()) return;

    const prev = previousCharacterLine(mesId);
    const charName = ctx().name2;
    await enqueue(async () => {
        try {
            const reply = await ask(PROMPTS.check.system, PROMPTS.check.user(prev, said, charName), 700);
            const result = parseJson(reply);
            const d = data();
            d.checked = (d.checked || 0) + 1;
            const errors = Array.isArray(result.errors) ? result.errors.filter((e) => e && (e.wrong || e.right)) : [];
            for (const e of errors) {
                d.mistakes.unshift({
                    id: uid(),
                    at: Date.now(),
                    said,
                    voice,
                    wrong: String(e.wrong || ''),
                    right: String(e.right || ''),
                    type: String(e.type || ''),
                    point: String(e.point || ''),
                    explain: String(e.explain || ''),
                    corrected: String(result.corrected || ''),
                });
            }
            d.sinceReport = (d.sinceReport || 0) + errors.length;
            save();
            document.dispatchEvent(new CustomEvent('ec:notebook-changed'));
            const every = Number(settings().reportEvery) || 0;
            if (every > 0 && d.sinceReport >= every) {
                generateReport({ auto: true });
            }
        } catch (error) {
            console.warn('[English Coach] check failed', error);
        }
    });
}

export function deleteMistake(id) {
    const d = data();
    d.mistakes = d.mistakes.filter((m) => m.id !== id);
    save();
}

let reportRunning = false;

export async function generateReport({ auto = false } = {}) {
    if (reportRunning) return;
    const d = data();
    const lastAt = d.reports[0]?.at || 0;
    const recent = d.mistakes.filter((m) => m.at > lastAt).slice(0, 80);
    if (!recent.length) {
        if (!auto) toast('No new mistakes since the last report.');
        return;
    }
    if (!hasProfile()) {
        if (!auto) toast('Choose an analysis connection profile first (Extensions → English Coach).', 'warning');
        return;
    }
    reportRunning = true;
    if (!auto) toast('Writing your report…');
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
        toast('A new report is in your notebook.', 'success');
        document.dispatchEvent(new CustomEvent('ec:notebook-changed'));
    } catch (error) {
        toast(errorText(error), 'error');
    } finally {
        reportRunning = false;
    }
}

export function initMistakes() {
    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.MESSAGE_SENT, (mesId) => {
        if (!settings().enabled || !settings().analyzeMessages) {
            consumeVoiceFlag();
            return;
        }
        checkMessage(Number(mesId));
    });
}
