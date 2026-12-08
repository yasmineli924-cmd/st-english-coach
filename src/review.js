import { data, save, settings } from './settings.js';
import { speak, stop } from './tts.js';
import { wordHtml } from './vocab.js';
import { escapeHtml, errorText, toast } from './util.js';

const DAY = 24 * 60 * 60 * 1000;
const BOX_DAYS = [0, 1, 2, 4, 7, 15, 30, 60];
const SESSION_SIZE = 20;

export function reviewable() {
    return data().words.filter((w) => w.status === 'ok' && w.info?.zh);
}

export function dueWords() {
    const now = Date.now();
    return reviewable()
        .filter((w) => (w.srs?.due || 0) <= now)
        .sort((a, b) => (a.srs?.due || 0) - (b.srs?.due || 0));
}

function grade(word, known) {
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

function shuffle(list) {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function sayWord(word, slow = false) {
    const text = `${word.text}. ${word.sentence || ''}`.trim();
    const rate = slow ? (Number(settings().slowRate) || 0.75) : 1;
    speak(text, { rate, owner: 'review' }).catch((e) => toast(errorText(e), 'error'));
}

function answerHtml(w, withSentence = true) {
    const i = w.info || {};
    return `
        <div class="ec-answer">
            <div class="ec-answer-word"><b>${escapeHtml(w.text)}</b>
                ${i.ipa ? `<span class="ec-ipa">${escapeHtml(i.ipa)}</span>` : ''}
                ${i.pos ? `<span class="ec-pos">${escapeHtml(i.pos)}</span>` : ''}</div>
            <div class="ec-zh">${escapeHtml(i.zh)}</div>
            ${i.zh_more ? `<div class="ec-muted">${escapeHtml(i.zh_more)}</div>` : ''}
            ${i.en ? `<div class="ec-en">${escapeHtml(i.en)}</div>` : ''}
            ${i.note ? `<div class="ec-note">${escapeHtml(i.note)}</div>` : ''}
            ${withSentence ? `<div class="ec-sentence">${wordHtml(w.text, w.sentence)}</div>` : ''}
        </div>`;
}

/** Flash cards (R1) and listening cards (R2). */
export function startCards(container, { listen = false, onExit }) {
    let queue = dueWords().slice(0, SESSION_SIZE).map((w) => w.id);
    let practice = false;
    if (!queue.length) {
        queue = shuffle(reviewable()).slice(0, SESSION_SIZE).map((w) => w.id);
        practice = true;
    }
    if (!queue.length) {
        container.innerHTML = '<div class="ec-empty">No words with meanings yet. Long-press words in the chat to save them.</div><button class="ec-btn" data-r="exit">Back</button>';
        container.querySelector('[data-r="exit"]').onclick = onExit;
        return;
    }
    const again = new Set();
    let known = 0;
    let unknown = 0;
    let revealed = false;

    const current = () => data().words.find((w) => w.id === queue[0]);

    function render() {
        while (queue.length && !current()) queue.shift();
        const w = current();
        if (!w) {
            stop();
            container.innerHTML = `
                <div class="ec-done">Done. Known ${known} · Again ${unknown}</div>
                <button class="ec-btn ec-primary" data-r="exit">Back</button>`;
            return;
        }
        const front = listen
            ? `<div class="ec-listen-front">
                    <button class="ec-btn ec-big" data-r="play"><i class="fa-solid fa-play"></i><span>Play</span></button>
                    <button class="ec-btn" data-r="slow"><i class="fa-solid fa-gauge-simple-low"></i><span>Slow</span></button>
               </div>`
            : `<div class="ec-card-front">
                    <div class="ec-card-word">${escapeHtml(w.text)}
                        <button class="ec-btn ec-icon" data-r="play" title="Play"><i class="fa-solid fa-volume-high"></i></button></div>
                    <div class="ec-sentence">${wordHtml(w.text, w.sentence)}</div>
               </div>`;
        container.innerHTML = `
            <div class="ec-review-head">
                <span>${listen ? 'Listen' : 'Cards'}${practice ? ' (extra practice)' : ''} · ${queue.length} left</span>
                <button class="ec-btn" data-r="exit">Exit</button>
            </div>
            ${front}
            ${revealed ? answerHtml(w, listen) : ''}
            <div class="ec-review-actions">
                ${revealed
        ? `<button class="ec-btn ec-bad" data-r="no">Don't know</button><button class="ec-btn ec-good" data-r="yes">Know</button>`
        : '<button class="ec-btn ec-primary" data-r="show">Show answer</button>'}
            </div>`;
        if (listen && !revealed) sayWord(w);
    }

    container.onclick = (e) => {
        const act = e.target.closest('[data-r]')?.dataset.r;
        if (!act) return;
        const w = current();
        if (act === 'exit') { stop(); onExit(); return; }
        if (act === 'play' && w) { sayWord(w); return; }
        if (act === 'slow' && w) { sayWord(w, true); return; }
        if (act === 'show') { revealed = true; render(); return; }
        if ((act === 'yes' || act === 'no') && w) {
            const ok = act === 'yes';
            if (!practice || !ok) grade(w, ok);
            queue.shift();
            if (ok) known++;
            else {
                unknown++;
                if (!again.has(w.id)) {
                    again.add(w.id);
                    queue.push(w.id);
                }
            }
            revealed = false;
            render();
        }
    };
    render();
}

/** Multiple-choice quiz (R3): every word must be answered correctly; a wrong one comes back with the other question type. */
export function startQuiz(container, { onExit }) {
    const pool = reviewable();
    if (pool.length < 4) {
        container.innerHTML = '<div class="ec-empty">Save at least 4 words with meanings to start a quiz.</div><button class="ec-btn" data-r="exit">Back</button>';
        container.querySelector('[data-r="exit"]').onclick = onExit;
        return;
    }
    const due = dueWords();
    const picked = [...due, ...shuffle(pool.filter((w) => !due.includes(w)))].slice(0, 10);
    let queue = shuffle(picked).map((w, i) => ({ id: w.id, type: i % 2 ? 'zh2en' : 'en2zh' }));
    const total = queue.length;
    let cleared = 0;
    let wrongCount = 0;
    let answered = null; // index chosen for the current question

    function optionsFor(q, w) {
        const others = shuffle(pool.filter((x) => x.id !== w.id));
        const label = (x) => (q.type === 'en2zh' ? x.info.zh : x.text);
        const seen = new Set([label(w)]);
        const opts = [w];
        for (const x of others) {
            if (opts.length >= 4) break;
            if (seen.has(label(x))) continue;
            seen.add(label(x));
            opts.push(x);
        }
        return shuffle(opts).map((x) => ({ id: x.id, text: label(x) }));
    }

    let options = [];

    function render() {
        const q = queue[0];
        if (!q) {
            stop();
            container.innerHTML = `
                <div class="ec-done">All ${total} correct. Wrong answers along the way: ${wrongCount}</div>
                <button class="ec-btn ec-primary" data-r="exit">Back</button>`;
            return;
        }
        const w = data().words.find((x) => x.id === q.id);
        if (!w) { queue.shift(); render(); return; }
        if (answered === null) options = optionsFor(q, w);
        const prompt = q.type === 'en2zh'
            ? `<div class="ec-card-word">${escapeHtml(w.text)}
                    <button class="ec-btn ec-icon" data-r="play" title="Play"><i class="fa-solid fa-volume-high"></i></button></div>
               <div class="ec-muted">Choose the meaning</div>`
            : `<div class="ec-card-word ec-zh">${escapeHtml(w.info.zh)}</div><div class="ec-muted">Choose the English</div>`;
        container.innerHTML = `
            <div class="ec-review-head">
                <span>Quiz · cleared ${cleared} / ${total}</span>
                <button class="ec-btn" data-r="exit">Exit</button>
            </div>
            ${prompt}
            <div class="ec-options">
                ${options.map((o, i) => {
        let cls = '';
        if (answered !== null) {
            if (o.id === w.id) cls = 'ec-good';
            else if (i === answered) cls = 'ec-bad';
        }
        return `<button class="ec-btn ec-option ${cls}" data-r="opt" data-i="${i}">${escapeHtml(o.text)}</button>`;
    }).join('')}
            </div>
            ${answered !== null && options[answered].id !== w.id ? '<button class="ec-btn ec-primary" data-r="next">Next</button>' : ''}`;
    }

    container.onclick = (e) => {
        const el = e.target.closest('[data-r]');
        const act = el?.dataset.r;
        if (!act) return;
        if (act === 'exit') { stop(); onExit(); return; }
        const q = queue[0];
        const w = q && data().words.find((x) => x.id === q.id);
        if (act === 'play' && w) { speak(w.text, { owner: 'review' }).catch((err) => toast(errorText(err), 'error')); return; }
        if (act === 'opt' && answered === null && w) {
            answered = Number(el.dataset.i);
            const ok = options[answered].id === w.id;
            render();
            if (ok) {
                setTimeout(() => {
                    queue.shift();
                    cleared++;
                    answered = null;
                    render();
                }, 600);
            } else {
                wrongCount++;
                grade(w, false);
            }
            return;
        }
        if (act === 'next' && q) {
            queue.shift();
            queue.push({ id: q.id, type: q.type === 'en2zh' ? 'zh2en' : 'en2zh' });
            answered = null;
            render();
        }
    };
    render();
}
