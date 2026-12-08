import { data, save } from './settings.js';
import { speak, stop } from './tts.js';
import { deleteWord, defineWord, retryPending, wordHtml } from './vocab.js';
import { deleteMistake, generateReport } from './mistakes.js';
import { dueWords, reviewable, startCards, startQuiz } from './review.js';
import { escapeHtml, errorText, formatDate, toast } from './util.js';

let root = null;
let tab = 'words';
let query = '';

function markdown(md) {
    const libs = SillyTavern.libs || {};
    const showdown = libs.showdown || globalThis.showdown;
    const purify = libs.DOMPurify || globalThis.DOMPurify;
    if (!showdown || !purify) return `<pre class="ec-pre">${escapeHtml(md)}</pre>`;
    const html = new showdown.Converter({ simpleLineBreaks: true, tables: true }).makeHtml(md);
    return purify.sanitize(html);
}

// ---------- CSV (R5) ----------

function csv() {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
    const head = ['word', 'lemma', 'ipa', 'pos', 'meaning_zh', 'explanation_en', 'sentence', 'added', 'seen_again'];
    const rows = data().words.map((w) => [
        w.text, w.lemma, w.info?.ipa, w.info?.pos, w.info?.zh, w.info?.en, w.sentence, formatDate(w.addedAt), w.seen || 0,
    ].map(cell).join(','));
    return [head.join(','), ...rows].join('\r\n');
}

function downloadCsv() {
    const blob = new Blob(['﻿', csv()], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `english-notebook-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function copyCsv() {
    try {
        await navigator.clipboard.writeText(csv());
        toast('CSV copied.', 'success');
    } catch (error) {
        toast(`Copy failed: ${errorText(error)}`, 'error');
    }
}

// ---------- Tabs ----------

function wordsTab() {
    const q = query.trim().toLowerCase();
    const words = data().words.filter((w) => !q
        || w.text.toLowerCase().includes(q)
        || (w.lemma || '').toLowerCase().includes(q)
        || (w.info?.zh || '').includes(q));
    const pending = data().words.filter((w) => w.status !== 'ok').length;
    const items = words.map((w) => {
        const i = w.info || {};
        const badge = w.status === 'ok' ? ''
            : w.status === 'error' ? `<span class="ec-badge ec-bad" title="${escapeHtml(w.err || '')}">failed</span>`
                : '<span class="ec-badge">waiting</span>';
        const examples = (w.ex || []).map((e) => `<div class="ec-sentence ec-ex">${wordHtml(w.text, e.s)}</div>`).join('');
        return `
            <details class="ec-item" data-id="${w.id}">
                <summary>
                    <b>${escapeHtml(w.text)}</b>
                    ${i.ipa ? `<span class="ec-ipa">${escapeHtml(i.ipa)}</span>` : ''}
                    ${i.pos ? `<span class="ec-pos">${escapeHtml(i.pos)}</span>` : ''}
                    <span class="ec-zh">${escapeHtml(i.zh || '')}</span>
                    ${badge}
                </summary>
                <div class="ec-item-body">
                    ${i.lemma && i.lemma.toLowerCase() !== w.text.toLowerCase() ? `<div class="ec-muted">Base form: ${escapeHtml(i.lemma)}</div>` : ''}
                    ${i.zh_more ? `<div class="ec-muted">${escapeHtml(i.zh_more)}</div>` : ''}
                    ${i.en ? `<div class="ec-en">${escapeHtml(i.en)}</div>` : ''}
                    ${i.note ? `<div class="ec-note">${escapeHtml(i.note)}</div>` : ''}
                    <div class="ec-sentence">${wordHtml(w.text, w.sentence)}</div>
                    ${examples ? `<div class="ec-muted">Seen again ${w.seen || 0}×</div>${examples}` : ''}
                    <div class="ec-muted">${escapeHtml(w.char || '')} · ${formatDate(w.addedAt)}</div>
                    <div class="ec-row">
                        <button class="ec-btn" data-a="say" data-id="${w.id}"><i class="fa-solid fa-volume-high"></i><span>Play</span></button>
                        <button class="ec-btn" data-a="redefine" data-id="${w.id}"><i class="fa-solid fa-rotate"></i><span>Explain again</span></button>
                        <button class="ec-btn ec-bad" data-a="del-word" data-id="${w.id}"><i class="fa-solid fa-trash-can"></i><span>Delete</span></button>
                    </div>
                </div>
            </details>`;
    }).join('');
    return `
        <div class="ec-row ec-toolbar">
            <input class="text_pole ec-search" type="search" placeholder="Search" value="${escapeHtml(query)}">
            ${pending ? `<button class="ec-btn" data-a="retry"><i class="fa-solid fa-rotate"></i><span>Explain ${pending} waiting</span></button>` : ''}
            <button class="ec-btn" data-a="csv"><i class="fa-solid fa-file-csv"></i><span>Export CSV</span></button>
            <button class="ec-btn" data-a="copy-csv"><i class="fa-solid fa-copy"></i><span>Copy CSV</span></button>
        </div>
        ${items || '<div class="ec-empty">No words yet. Long-press a word in the chat to save it.</div>'}`;
}

function mistakesTab() {
    const d = data();
    const items = d.mistakes.map((m) => `
        <div class="ec-item ec-mistake">
            <div><del>${escapeHtml(m.wrong)}</del> → <ins>${escapeHtml(m.right)}</ins>
                <span class="ec-pos">${escapeHtml(m.type)}</span>
                ${m.voice ? '<i class="fa-solid fa-microphone ec-muted" title="Voice input"></i>' : ''}</div>
            ${m.point ? `<div class="ec-point">${escapeHtml(m.point)}</div>` : ''}
            ${m.explain ? `<div class="ec-note">${escapeHtml(m.explain)}</div>` : ''}
            <div class="ec-muted">You said: ${escapeHtml(m.said)}</div>
            ${m.corrected ? `<div class="ec-en">Better: ${escapeHtml(m.corrected)}</div>` : ''}
            <div class="ec-row ec-muted">${formatDate(m.at)}
                <button class="ec-btn ec-small" data-a="del-mistake" data-id="${m.id}" title="Delete"><i class="fa-solid fa-trash-can"></i></button></div>
        </div>`).join('');
    return `
        <div class="ec-muted ec-toolbar">Checked ${d.checked || 0} lines · ${d.mistakes.length} mistakes · ${d.sinceReport || 0} since the last report</div>
        ${items || '<div class="ec-empty">No mistakes recorded yet. Your messages are checked in the background after you send them.</div>'}`;
}

function reportsTab() {
    const items = data().reports.map((r, i) => `
        <details class="ec-item" ${i === 0 ? 'open' : ''}>
            <summary><b>${formatDate(r.at)}</b> <span class="ec-muted">${r.count} mistakes</span></summary>
            <div class="ec-item-body ec-md">${markdown(r.md)}</div>
        </details>`).join('');
    return `
        <div class="ec-row ec-toolbar">
            <button class="ec-btn ec-primary" data-a="report"><i class="fa-solid fa-wand-magic-sparkles"></i><span>Write a report now</span></button>
        </div>
        ${items || '<div class="ec-empty">No reports yet. One is written automatically after enough new mistakes.</div>'}`;
}

function reviewTab() {
    const due = dueWords().length;
    const total = reviewable().length;
    return `
        <div class="ec-review-menu">
            <button class="ec-btn ec-big" data-a="cards"><i class="fa-solid fa-clone"></i><span>Cards</span><small>${due} due · ${total} words</small></button>
            <button class="ec-btn ec-big" data-a="listen"><i class="fa-solid fa-headphones"></i><span>Listen</span><small>hear it, then recall</small></button>
            <button class="ec-btn ec-big" data-a="quiz"><i class="fa-solid fa-list-check"></i><span>Quiz</span><small>all correct to pass</small></button>
        </div>
        <div class="ec-review-area"></div>`;
}

function render() {
    if (!root) return;
    const d = data();
    const tabs = [
        ['words', `Words (${d.words.length})`],
        ['mistakes', `Mistakes (${d.mistakes.length})`],
        ['reports', `Reports (${d.reports.length})`],
        ['review', 'Review'],
    ];
    const body = tab === 'words' ? wordsTab() : tab === 'mistakes' ? mistakesTab() : tab === 'reports' ? reportsTab() : reviewTab();
    root.innerHTML = `
        <div class="ec-tabs">${tabs.map(([k, label]) => `<button class="ec-tab ${k === tab ? 'ec-active' : ''}" data-tab="${k}">${label}</button>`).join('')}</div>
        <div class="ec-tab-body">${body}</div>`;
    const search = root.querySelector('.ec-search');
    if (search) {
        search.addEventListener('input', () => {
            query = search.value;
            const pos = search.selectionStart;
            render();
            const again = root.querySelector('.ec-search');
            again?.focus();
            again?.setSelectionRange(pos, pos);
        });
    }
}

function startReview(kind) {
    const area = root.querySelector('.ec-review-area');
    root.querySelector('.ec-review-menu')?.remove();
    const onExit = () => { area.onclick = null; render(); };
    if (kind === 'quiz') startQuiz(area, { onExit });
    else startCards(area, { listen: kind === 'listen', onExit });
}

function onClick(e) {
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) {
        stop();
        tab = tabBtn.dataset.tab;
        render();
        return;
    }
    const btn = e.target.closest('[data-a]');
    if (!btn) return;
    const id = btn.dataset.id;
    const act = btn.dataset.a;
    const word = id ? data().words.find((w) => w.id === id) : null;
    switch (act) {
        case 'say':
            if (word) speak(`${word.text}. ${word.sentence || ''}`, { owner: 'notebook' }).catch((err) => toast(errorText(err), 'error'));
            break;
        case 'redefine':
            if (word) { defineWord(word); toast('Asking the analysis model…'); }
            break;
        case 'del-word':
            if (word && confirm(`Delete "${word.text}"?`)) { deleteWord(id); render(); }
            break;
        case 'retry':
            toast(`Explaining ${retryPending()} words…`);
            break;
        case 'csv': downloadCsv(); break;
        case 'copy-csv': copyCsv(); break;
        case 'del-mistake': deleteMistake(id); render(); break;
        case 'report': generateReport(); break;
        case 'cards': case 'listen': case 'quiz': startReview(act); break;
    }
}

const onChanged = () => {
    // Do not disturb a running review session or an open search box.
    if (!root || tab === 'review' || document.activeElement?.classList.contains('ec-search')) return;
    const open = [...root.querySelectorAll('details[open][data-id]')].map((n) => n.dataset.id);
    render();
    open.forEach((id) => root.querySelector(`details[data-id="${id}"]`)?.setAttribute('open', ''));
};

export async function openNotebook(startTab = 'words') {
    const { Popup, POPUP_TYPE } = SillyTavern.getContext();
    tab = startTab;
    query = '';
    root = document.createElement('div');
    root.className = 'ec-nb';
    root.addEventListener('click', onClick);
    document.addEventListener('ec:notebook-changed', onChanged);
    render();
    const popup = new Popup(root, POPUP_TYPE.DISPLAY, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        onClose: () => {
            stop();
            document.removeEventListener('ec:notebook-changed', onChanged);
            root = null;
            save();
        },
    });
    await popup.show();
}
