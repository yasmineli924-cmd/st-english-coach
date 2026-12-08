import { data } from './settings.js';
import * as tts from './tts.js';
import { chatQuestions, dueWords, grade, reviewable, wordQuestions } from './review.js';
import { completeLevel, levelState, levelWords } from './chatview.js';
import { wordHtml } from './vocab.js';
import { currentScreen, go, ic, registerScreen, toast } from './phone.js';
import { errorText, escapeHtml, shuffle } from './util.js';

const PROMPT = {
    'listen-choose': '听这句，选出你听到的',
    'listen-blank': '听这句，补上空格',
    'listen-meaning': '听一听，选出意思',
    en2zh: '选出它在这里的意思',
    zh2en: '选出对应的英文',
};

let el = null;
let body = null;
let Q = null;
let view = 'home';
let startToken = 0;

const findWordById = (id) => data().words.find((w) => w.id === id);

function setTitle(t) {
    el.querySelector('.ec-ttl-main').textContent = t;
}

function showHome() {
    Q = null;
    view = 'home';
    startToken++;
    tts.stop();
    setTitle('闯关');
    const st = levelState();
    const pool = reviewable();
    const due = dueWords().length;
    let h = '';
    if (!st) {
        h += '<div class="ec-empty">打开一个角色的聊天后，每聊满几句就能闯一关。</div>';
    } else {
        if (st.done.length) {
            h += `<div class="ec-lv"><div class="ec-lvn">${ic('check')}</div><div class="ec-lvt">已经过了 ${st.done.length} 关<small>最近一关：第 ${st.done.at(-1).level} 关</small></div></div>`;
        }
        h += st.ready
            ? `<div class="ec-lv ec-cur"><div class="ec-lvn">${st.level}</div><div class="ec-lvt">第 ${st.level} 关<small>最近 ${st.every} 句已经聊完，可以挑战</small></div><button class="ec-btn ec-sm" data-q="level">开始</button></div>`
            : `<div class="ec-lv ec-cur"><div class="ec-lvn">${st.level}</div><div class="ec-lvt">第 ${st.level} 关<small>已聊 ${st.count}/${st.every} 句，再聊 ${st.every - st.count} 句解锁</small></div>${st.lines.length >= 3 ? '<button class="ec-btn ec-sm ec-ghost" data-q="practice">先试试</button>' : ''}</div>`;
        h += `<div class="ec-lv ec-lock"><div class="ec-lvn">${ic('lock')}</div><div class="ec-lvt">第 ${st.level + 1} 关<small>再聊 ${st.every} 句</small></div></div>`;
    }
    h += `<div class="ec-gt">生词本</div>
        <div class="ec-lv"><div class="ec-lvn ec-blue">${ic('book')}</div><div class="ec-lvt">生词本复习<small>${pool.length < 4 ? '存够 4 个有释义的词才能开始' : `待复习 ${due} 个词`}</small></div>
        ${pool.length >= 4 ? '<button class="ec-btn ec-sm" data-q="words">开始</button>' : ''}</div>
        <p class="ec-rule">规则：全部答对才算过关。答错的题会换一种题型，放到最后再考一次。聊天关的题只从那几句里出：听音选句、听音填空、听音选意思、英选中、中选英。</p>`;
    body.innerHTML = h;
}

async function start(kind) {
    if (kind === 'words') {
        const qs = wordQuestions(8);
        if (!qs.length) { toast('存够 4 个有释义的词才能开始'); showHome(); return; }
        begin('words', qs, '生词本复习');
        return;
    }
    const st = levelState();
    if (!st) { showHome(); return; }
    if (kind === 'level' && !st.ready) {
        toast(`再聊 ${st.every - st.count} 句才能闯这一关`);
        showHome();
        return;
    }
    view = 'loading';
    setTitle(kind === 'level' ? `第 ${st.level} 关` : '练习');
    body.innerHTML = `<div class="ec-empty"><div class="ec-spin">${ic('spinner', 'fa-spin')}</div>正在出题…</div>`;
    const token = ++startToken;
    let questions = [];
    try {
        ({ questions } = await chatQuestions(st.lines, levelWords(st.lines), 6));
    } catch (error) {
        toast(errorText(error));
    }
    if (token !== startToken || currentScreen() !== 'quiz') return;
    if (questions.length < 2) {
        toast('这几句太少，出不了题');
        showHome();
        return;
    }
    begin(kind, questions, kind === 'level' ? `第 ${st.level} 关` : `第 ${st.level} 关 · 练习`);
}

function begin(kind, questions, title) {
    Q = { kind, title, queue: questions.map((q) => ({ ...q })), total: questions.length, passed: 0, wrong: 0, wrongWords: new Set(), cur: null, answered: false };
    view = 'play';
    setTitle(title);
    next();
}

function play(rate = 1) {
    if (!Q?.cur?.audio) return;
    tts.speak(Q.cur.audio, { owner: 'quiz', rate }).catch((e) => toast(errorText(e)));
}

function next() {
    if (!Q) return;
    if (!Q.queue.length) { finish(); return; }
    Q.cur = Q.queue.shift();
    Q.answered = false;
    Q.cur.order = shuffle(Q.cur.options.map((_, i) => i));
    renderQ();
    if (Q.cur.audio) setTimeout(() => { if (Q?.cur && !Q.answered && currentScreen() === 'quiz') play(); }, 300);
}

function renderQ() {
    const q = Q.cur;
    let main = '';
    if (q.audio) {
        main += `<div class="ec-qplay"><button class="ec-qbig" data-qa="play">${ic('play')}</button>
            <button class="ec-btn ec-sm ec-ghost" data-qa="slow">慢一点</button></div>`;
    }
    if (q.type === 'listen-blank') main += `<div class="ec-qsent">${escapeHtml(q.text)}</div>`;
    if (q.type === 'en2zh') main += `<div class="ec-qword">${escapeHtml(q.word)}</div>${q.sentence ? `<div class="ec-qsent">${wordHtml(q.word, q.sentence)}</div>` : ''}`;
    if (q.type === 'zh2en') main += `<div class="ec-qword ec-qzh">${escapeHtml(q.zh)}</div>`;
    body.innerHTML = `
        <div class="ec-qtop"><div class="ec-qbar"><i style="width:${(Q.passed / Q.total) * 100}%"></i></div>
            <div class="ec-qmeta"><span>已过 ${Q.passed} / ${Q.total}</span>${q.retry ? '<span class="ec-retry">刚才错了，换个题型再考</span>' : `<span>途中答错 ${Q.wrong}</span>`}</div></div>
        <div class="ec-qmain"><div class="ec-qprompt">${PROMPT[q.type] || ''}</div>${main}
            ${q.order.map((i) => `<button class="ec-opt" data-o="${i}">${escapeHtml(q.options[i])}</button>`).join('')}
            <div class="ec-qreveal"></div>
        </div>
        <div class="ec-qnext"><button class="ec-btn" data-qa="next">下一题</button></div>`;
}

function answer(pick) {
    if (!Q || Q.answered) return;
    Q.answered = true;
    const q = Q.cur;
    const ok = pick === q.answer;
    body.querySelectorAll('.ec-opt').forEach((b) => {
        const i = Number(b.dataset.o);
        if (i === q.answer) b.classList.add('ec-right');
        else if (i === pick) b.classList.add('ec-wrong');
    });
    const word = q.wordId && findWordById(q.wordId);
    if (ok) {
        Q.passed++;
        if (word && !Q.wrongWords.has(q.wordId)) grade(word, true);
        body.querySelector('.ec-qbar i').style.width = `${(Q.passed / Q.total) * 100}%`;
        setTimeout(next, 750);
        return;
    }
    Q.wrong++;
    if (word && !Q.wrongWords.has(q.wordId)) {
        Q.wrongWords.add(q.wordId);
        grade(word, false);
    }
    const { order, retry, ...plain } = q;
    Q.queue.push(q.alt ? { ...q.alt, alt: plain, retry: true } : { ...plain, retry: true });
    if (q.audio) body.querySelector('.ec-qreveal').innerHTML = `<div class="ec-card ec-qline">原句：${escapeHtml(q.audio)}</div>`;
    body.querySelector('.ec-qnext').classList.add('ec-on');
}

function finish() {
    view = 'done';
    tts.stop();
    let title = '';
    if (Q.kind === 'level') {
        const st = levelState();
        title = `全部答对，第 ${st?.level ?? ''} 关通过`;
        completeLevel();
    } else if (Q.kind === 'practice') {
        title = '练习完成（不算过关）';
    } else {
        title = '生词本这一轮复习完了';
    }
    const sub = Q.wrong ? `途中答错 ${Q.wrong} 题，都已经换题型重考并答对。答错的词会更早再出现。` : '一次都没错。';
    body.innerHTML = `<div class="ec-qdone"><div class="ec-qtrophy">${ic('trophy')}</div><h2>${title}</h2><p>${sub}</p>
        <div class="ec-qbtns"><button class="ec-btn ec-ghost" data-qa="home">返回闯关</button><button class="ec-btn" data-qa="chat">回去聊天</button></div></div>`;
    Q = null;
    document.dispatchEvent(new CustomEvent('ec:badges'));
}

export function initQuiz() {
    el = document.createElement('section');
    el.innerHTML = `<div class="ec-hd"><button class="ec-hb" data-qa="back" title="返回">${ic('chevron-left')}</button>
        <div class="ec-ttl"><span class="ec-ttl-main">闯关</span><small class="ec-ttl-sub"></small></div><span class="ec-sp"></span></div>
        <div class="ec-body"></div>`;
    body = el.querySelector('.ec-body');
    registerScreen('quiz', {
        el,
        onShow: (arg) => {
            if (arg?.start) start(arg.start);
            else showHome();
        },
        onHide: () => {
            startToken++;
            tts.stop();
        },
    });
    el.addEventListener('click', (e) => {
        const q = e.target.closest('[data-q]');
        if (q) { start(q.dataset.q); return; }
        const a = e.target.closest('[data-qa]');
        if (a) {
            const k = a.dataset.qa;
            if (k === 'back') { if (view === 'home') go('home'); else showHome(); }
            if (k === 'play') play();
            if (k === 'slow') play(0.75);
            if (k === 'next') next();
            if (k === 'home') showHome();
            if (k === 'chat') go('chat');
            return;
        }
        const o = e.target.closest('[data-o]');
        if (o) answer(Number(o.dataset.o));
    });
}
