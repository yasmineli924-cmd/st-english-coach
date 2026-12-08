import { data, save, settings } from './settings.js';
import * as tts from './tts.js';
import { defineWord, deleteWord, retryPending, wordHtml } from './vocab.js';
import { deleteMistake, generateReport, isReportRunning, typeLabel } from './mistakes.js';
import { isDue } from './review.js';
import { ask, enqueue, hasProfile, PROMPTS } from './llm.js';
import { closeSheet, currentScreen, go, header, ic, openSheet, registerScreen, toast } from './phone.js';
import { errorText, escapeHtml, timeLabel } from './util.js';

const say = (text, rate = 1, owner = 'app') => tts.speak(text, { rate, owner }).catch((e) => toast(errorText(e)));

function markdown(md) {
    const libs = SillyTavern.libs || {};
    const showdown = libs.showdown || globalThis.showdown;
    const purify = libs.DOMPurify || globalThis.DOMPurify;
    if (!showdown || !purify) return `<pre>${escapeHtml(md)}</pre>`;
    return purify.sanitize(new showdown.Converter({ simpleLineBreaks: true, tables: true }).makeHtml(md));
}

// ---------- Words ----------

let wordsEl = null;
let filter = 'all';

function wordStatus(w) {
    if (w.status === 'ok') return `<div class="ec-wz">${escapeHtml(w.info?.zh || '')}</div>`;
    if (w.status === 'error') return '<div class="ec-wz ec-muted">解释失败，点开可以重试</div>';
    return `<div class="ec-wz ec-muted">${hasProfile() ? '正在按语境解释…' : '选好分析模型后会自动解释'}</div>`;
}

function renderWords() {
    const all = data().words;
    const q = wordsEl.querySelector('.ec-search input').value.trim().toLowerCase();
    let ws = all;
    if (filter === 'due') ws = ws.filter(isDue);
    if (filter === 'done') ws = ws.filter((w) => (w.srs?.box || 0) >= 4);
    if (q) ws = ws.filter((w) => w.text.toLowerCase().includes(q) || (w.info?.zh || '').includes(q));
    wordsEl.querySelector('.ec-ttl-sub').textContent = `${all.length} 个 · 待复习 ${all.filter(isDue).length}`;
    const pending = all.filter((w) => w.status !== 'ok').length;
    wordsEl.querySelector('.ec-wlist').innerHTML = (pending && hasProfile()
        ? `<div class="ec-note">${pending} 个词还没有释义 <button class="ec-link" data-wa="retry">重新解释</button></div>` : '')
        + (ws.length ? `<div class="ec-group-card">${ws.map((w) => `
        <div class="ec-witem" data-id="${w.id}">
            <div class="ec-wm">
                <div class="ec-wl"><b>${escapeHtml(w.text)}</b>${w.info?.ipa ? `<span class="ec-ipa">${escapeHtml(w.info.ipa)}</span>` : ''}${w.info?.pos ? `<span class="ec-pos">${escapeHtml(w.info.pos)}</span>` : ''}</div>
                ${wordStatus(w)}
                <div class="ec-wex">${wordHtml(w.text, w.sentence)}</div>
            </div>
            <div class="ec-wr"><button class="ec-round" data-say="${escapeHtml(w.text)}">${ic('volume-high')}</button>${isDue(w) ? '<span class="ec-due">待复习</span>' : ''}</div>
        </div>`).join('')}</div>`
            : `<div class="ec-empty">${all.length ? '没有符合的词' : '还没有存词。<br>在聊天里转出英文后，点一下单词就能存进来。'}</div>`);
}

function openWordSheet(id) {
    const w = data().words.find((x) => x.id === id);
    if (!w) return;
    const i = w.info || {};
    const ex = (w.ex || []).slice(0, 3);
    openSheet(`
        <div class="ec-sh-w">${escapeHtml(w.text)}<button class="ec-round" data-s="say">${ic('volume-high')}</button></div>
        <div class="ec-sh-ipa">${[i.ipa, i.pos].filter(Boolean).map(escapeHtml).join(' · ') || '&nbsp;'}</div>
        ${w.status === 'ok' ? `<div class="ec-sh-zh">${escapeHtml(i.zh)}</div>
            ${i.zh_more ? `<div class="ec-sh-more">${escapeHtml(i.zh_more)}</div>` : ''}
            ${i.en ? `<div class="ec-sh-en">${escapeHtml(i.en)}</div>` : ''}
            ${i.note ? `<div class="ec-sh-note">${escapeHtml(i.note)}</div>` : ''}` : wordStatus(w)}
        <div class="ec-sh-sec">在聊天里遇到的原句</div>
        <div class="ec-sh-ex"><button class="ec-round" data-s="ex">${ic('play')}</button><span>${wordHtml(w.text, w.sentence)}</span></div>
        ${ex.length ? `<div class="ec-sh-sec">后来又遇到</div>${ex.map((e, k) => `<div class="ec-sh-ex"><button class="ec-round" data-s="ex${k}">${ic('play')}</button><span>${wordHtml(w.text, e.s)}</span></div>`).join('')}` : ''}
        <div class="ec-sh-meta">${w.char ? `来自和 ${escapeHtml(w.char)} 的聊天 · ` : ''}又遇到 ${w.seen || 0} 次${isDue(w) ? ' · 待复习' : ''}</div>
        <div class="ec-sh-btns"><button class="ec-btn ec-ghost" data-s="again">重新解释</button><button class="ec-btn ec-danger" data-s="del">删除</button></div>`,
    (e) => {
        const b = e.target.closest('[data-s]');
        if (!b) return;
        const k = b.dataset.s;
        if (k === 'say') say(w.text);
        else if (k === 'ex') say(w.sentence);
        else if (k.startsWith('ex')) say(ex[Number(k.slice(2))]?.s);
        else if (k === 'again') {
            if (!hasProfile()) { toast('先在设置里选一个分析用的模型'); return; }
            defineWord(w);
            toast('正在重新解释');
            closeSheet();
            renderWords();
        } else if (k === 'del') {
            if (b.dataset.sure) {
                deleteWord(w.id);
                closeSheet();
                renderWords();
                toast('已删除');
            } else {
                b.dataset.sure = '1';
                b.textContent = '再点一次删除';
            }
        }
    });
}

function initWords() {
    wordsEl = document.createElement('section');
    wordsEl.innerHTML = `${header({ title: '生词本', right: '<button class="ec-hb ec-txt" data-wa="quiz">闯关</button>' })}
        <div class="ec-search">${ic('magnifying-glass')}<input type="search" placeholder="搜单词或中文"></div>
        <div class="ec-chips"><button class="ec-chip ec-on" data-f="all">全部</button><button class="ec-chip" data-f="due">待复习</button><button class="ec-chip" data-f="done">已掌握</button></div>
        <div class="ec-body ec-wlist"></div>`;
    registerScreen('words', { el: wordsEl, onShow: renderWords });
    wordsEl.querySelector('.ec-search input').addEventListener('input', renderWords);
    wordsEl.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-f]');
        if (chip) {
            filter = chip.dataset.f;
            wordsEl.querySelectorAll('.ec-chip').forEach((c) => c.classList.toggle('ec-on', c === chip));
            renderWords();
            return;
        }
        const a = e.target.closest('[data-wa]');
        if (a?.dataset.wa === 'quiz') { go('quiz', { start: 'words' }); return; }
        if (a?.dataset.wa === 'retry') { toast(`正在重新解释 ${retryPending()} 个词`); return; }
        const s = e.target.closest('[data-say]');
        if (s) { say(s.dataset.say); return; }
        const row = e.target.closest('.ec-witem');
        if (row) openWordSheet(row.dataset.id);
    });
    document.addEventListener('ec:notebook-changed', () => {
        if (currentScreen() === 'words' && document.activeElement !== wordsEl.querySelector('.ec-search input')) renderWords();
    });
}

// ---------- Saved voice lines ----------

let favsEl = null;
const favShown = new Set();
const favZh = new Set();
const favBusy = new Set();

function renderFavs() {
    const favs = data().favs;
    favsEl.querySelector('.ec-ttl-sub').textContent = favs.length ? `${favs.length} 条` : '';
    favsEl.querySelector('.ec-body').innerHTML = favs.length ? favs.map((f) => `
        <div class="ec-card ec-fcard" data-id="${f.id}">
            <div class="ec-frow">
                <button class="ec-fplay${tts.isPlaying(`fav:${f.id}`) ? ' ec-playing' : ''}" data-fa="play">${ic('play')}<span>播放</span></button>
                <button class="ec-fslow" data-fa="slow">慢放</button><span class="ec-sp"></span>
                <button class="ec-fstar" data-fa="unfav" title="取消收藏">${ic('star')}</button>
            </div>
            <div class="ec-ftext${favShown.has(f.id) ? '' : ' ec-blur'}" data-fa="show">${escapeHtml(f.text)}</div>
            ${favShown.has(f.id) ? '' : '<div class="ec-fhint">先听，想好意思再点开文字</div>'}
            <div class="ec-fmeta"><button class="ec-link" data-fa="zh">${favZh.has(f.id) ? '收起中文' : '看中文'}</button><span>${escapeHtml(f.char || '')} · ${timeLabel(f.at)}</span></div>
            ${favZh.has(f.id) ? `<div class="ec-zh">${favBusy.has(f.id) ? '正在翻成中文…' : escapeHtml(f.zh || '')}</div>` : ''}
        </div>`).join('')
        : '<div class="ec-empty">还没有收藏的语音。<br>在聊天里长按语音条，点「收藏」。</div>';
}

async function favTranslate(f) {
    if (f.zh) return;
    if (!hasProfile()) { favZh.delete(f.id); toast('要翻成中文，先在设置里选一个分析用的模型'); return; }
    favBusy.add(f.id);
    renderFavs();
    try {
        f.zh = (await enqueue(() => ask(PROMPTS.translate.system, PROMPTS.translate.user(f.text), 500))).trim();
        save();
    } catch (error) {
        favZh.delete(f.id);
        toast(errorText(error));
    } finally {
        favBusy.delete(f.id);
        renderFavs();
    }
}

function initFavs() {
    favsEl = document.createElement('section');
    favsEl.innerHTML = `${header({ title: '语音收藏' })}<div class="ec-body ec-pad"></div>`;
    registerScreen('favs', { el: favsEl, onShow: renderFavs, onHide: () => tts.stop() });
    favsEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-fa]');
        if (!b) return;
        const f = data().favs.find((x) => x.id === b.closest('[data-id]')?.dataset.id);
        if (!f) return;
        const k = b.dataset.fa;
        if (k === 'play' || k === 'slow') {
            tts.speak(f.text, { owner: `fav:${f.id}`, rate: k === 'slow' ? (Number(settings().slowRate) || 0.75) : 1 })
                .catch((err) => toast(errorText(err)));
            return;
        }
        if (k === 'show') favShown.add(f.id);
        if (k === 'zh') {
            if (favZh.has(f.id)) favZh.delete(f.id);
            else { favZh.add(f.id); favTranslate(f); }
        }
        if (k === 'unfav') {
            const d = data();
            d.favs = d.favs.filter((x) => x !== f);
            save();
            toast('已取消收藏');
        }
        renderFavs();
    });
    tts.onPlayerState((st) => {
        favsEl.querySelectorAll('.ec-fcard').forEach((c) => {
            c.querySelector('.ec-fplay')?.classList.toggle('ec-playing', st.owner === `fav:${c.dataset.id}` || st.loading === `fav:${c.dataset.id}`);
        });
    });
    document.addEventListener('ec:notebook-changed', () => { if (currentScreen() === 'favs') renderFavs(); });
}

// ---------- Mistakes and reports ----------

let mistEl = null;
let mistTab = 'err';

function highlight(said, wrong, cls) {
    const safe = escapeHtml(said);
    const w = escapeHtml(wrong || '');
    if (!w || !safe.includes(w)) return safe;
    return safe.replace(w, `<${cls}>${w}</${cls}>`);
}

function renderMist() {
    const d = data();
    localStorage.setItem('englishCoach.mistSeen', String(Date.now()));
    mistEl.querySelectorAll('.ec-tabs button').forEach((b) => {
        b.classList.toggle('ec-on', b.dataset.t === mistTab);
        b.textContent = b.dataset.t === 'err' ? `我的错误 ${d.mistakes.length}` : `定期总结 ${d.reports.length}`;
    });
    const body = mistEl.querySelector('.ec-body');
    if (mistTab === 'rep') {
        const running = isReportRunning();
        body.innerHTML = `<div class="ec-center"><button class="ec-btn ec-sm${running ? ' ec-ghost' : ''}" data-ma="report" ${running ? 'disabled' : ''}>${running ? '正在写总结…' : '现在总结一次'}</button></div>`
            + (d.reports.length ? d.reports.map((r) => `<div class="ec-card ec-report"><div class="ec-rmeta">${timeLabel(r.at)} · 根据 ${r.count} 条错误</div>${markdown(r.md)}</div>`).join('')
                : '<div class="ec-empty">还没有总结。攒够设置里的错误条数会自动写一份，也可以点上面的按钮。</div>');
        return;
    }
    body.innerHTML = d.mistakes.length ? d.mistakes.slice(0, 200).map((m) => `
        <div class="ec-card" data-id="${m.id}">
            <div class="ec-tags"><span class="ec-tag">${escapeHtml(typeLabel(m.type))}</span>${m.voice ? '<span class="ec-tag ec-tag-v">语音输入</span>' : ''}<span class="ec-mt">${timeLabel(m.at)}</span></div>
            <div class="ec-msaid">${highlight(m.said, m.wrong, 'del')}</div>
            <div class="ec-mfix">→ ${m.corrected ? escapeHtml(m.corrected) : highlight(m.said, m.wrong, 'ins').replace(escapeHtml(m.wrong), escapeHtml(m.right))}</div>
            ${m.point ? `<div class="ec-mpoint">${escapeHtml(m.point)}</div>` : ''}
            <div class="ec-ex">${escapeHtml(m.explain)}</div>
            <div class="ec-mrow"><button class="ec-link" data-ma="say">听正确的说法</button><button class="ec-link ec-muted" data-ma="del">删除</button></div>
        </div>`).join('')
        : '<div class="ec-empty">还没有记录。<br>你在聊天里发的英文会自动检查（要先在设置里选好分析模型）。</div>';
}

function initMist() {
    mistEl = document.createElement('section');
    mistEl.innerHTML = `${header({ title: '纠错本' })}
        <div class="ec-tabs"><button data-t="err" class="ec-on">我的错误</button><button data-t="rep">定期总结</button></div>
        <div class="ec-body ec-pad"></div>`;
    registerScreen('mist', { el: mistEl, onShow: renderMist });
    mistEl.addEventListener('click', (e) => {
        const t = e.target.closest('[data-t]');
        if (t) { mistTab = t.dataset.t; renderMist(); return; }
        const a = e.target.closest('[data-ma]');
        if (!a) return;
        if (a.dataset.ma === 'report') { generateReport(); return; }
        const m = data().mistakes.find((x) => x.id === a.closest('[data-id]')?.dataset.id);
        if (!m) return;
        if (a.dataset.ma === 'say') say(m.corrected || m.said.replace(m.wrong, m.right));
        if (a.dataset.ma === 'del') { deleteMistake(m.id); renderMist(); }
    });
    document.addEventListener('ec:notebook-changed', () => { if (currentScreen() === 'mist') renderMist(); });
}

export function initApps() {
    initWords();
    initFavs();
    initMist();
}
