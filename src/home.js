import { data, stats } from './settings.js';
import { dueWords } from './review.js';
import { charName, levelState, unreadCount } from './chatview.js';
import { currentScreen, ic, registerScreen } from './phone.js';
import { escapeHtml } from './util.js';

let el = null;

const APPS = [
    { go: 'chat', icon: 'comment-dots', label: '聊天', cls: 'ec-ic-chat', badge: 'chat' },
    { go: 'words', icon: 'book', label: '生词本', cls: 'ec-ic-words', badge: 'words' },
    { go: 'favs', icon: 'star', label: '语音收藏', cls: 'ec-ic-favs' },
    { go: 'quiz', icon: 'trophy', label: '闯关', cls: 'ec-ic-quiz', badge: 'quiz' },
    { go: 'mist', icon: 'pen', label: '纠错本', cls: 'ec-ic-mist', badge: 'mist' },
    { go: 'set', icon: 'gear', label: '设置', cls: 'ec-ic-set' },
];

function render() {
    if (!el) return;
    const st = stats();
    const due = dueWords().length;
    const unread = unreadCount();
    const level = levelState();
    const name = charName();
    const lastSeen = Number(localStorage.getItem('englishCoach.mistSeen') || 0);
    const newMist = data().mistakes.filter((m) => m.at > lastSeen).length;
    const badges = { chat: unread, words: due, quiz: level?.ready ? '!' : 0, mist: newMist };
    el.innerHTML = `
        <div class="ec-home-top">
            <div class="ec-hello"><b>English Coach</b><span>${name ? `和 ${escapeHtml(name)} 的小手机` : '英语小手机'}</span></div>
            <button class="ec-hclose" data-close title="收起">${ic('chevron-down')}</button>
        </div>
        <div class="ec-widget">
            <div class="ec-wt">今天</div>
            <div class="ec-stats">
                <div><b>${st.heard || 0}</b><span>听了语音</span></div>
                <div><b>${st.saved || 0}</b><span>新存的词</span></div>
                <div><b>${due}</b><span>待复习</span></div>
                <div><b>${st.streak || 0}</b><span>连续天数</span></div>
            </div>
        </div>
        ${name ? `<div class="ec-notif" data-go="chat"><div class="ec-ava">${escapeHtml(name.charAt(0).toUpperCase())}</div>
            <div class="ec-nt"><b>${escapeHtml(name)}</b><span>${unread ? `发来 ${unread} 条语音，还没听` : (level?.ready ? `第 ${level.level} 关可以闯了` : '点开继续聊天')}</span></div></div>` : ''}
        <div class="ec-grid">
            ${APPS.map((a) => {
        const b = a.badge ? badges[a.badge] : 0;
        return `<div class="ec-app" data-go="${a.go}"><div class="ec-icon ${a.cls}">${ic(a.icon)}${b ? `<i class="ec-badge">${b}</i>` : ''}</div><span>${a.label}</span></div>`;
    }).join('')}
        </div>`;
}

export function initHome() {
    el = document.createElement('section');
    el.classList.add('ec-home');
    registerScreen('home', { el, onShow: render });
    const refresh = () => { if (currentScreen() === 'home') render(); };
    document.addEventListener('ec:badges', refresh);
    document.addEventListener('ec:notebook-changed', refresh);
}
