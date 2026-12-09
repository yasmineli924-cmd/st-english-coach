import { data, save, settings, VERSION } from './settings.js';
import * as tts from './tts.js';
import { retryPending } from './vocab.js';
import { generateReport } from './mistakes.js';
import { applyEnabled, header, open, registerScreen } from './phone.js';
import { chatModelName, connectionKey, listModels } from './llm.js';
import { errorText, escapeHtml, formatDate, notify } from './util.js';

const TTS_MODELS = ['s3-pro', 's3-pro-free', 's2.1-pro', 's2-pro', 's1'];

const GROUPS = [
    {
        title: '声音（Fish Audio）',
        fields: [
            { k: 'apiKey', type: 'password', label: 'API Key', ph: 'sk-fish-...' },
            { k: 'voiceId', type: 'text', label: '声音 ID', ph: '声音页面里的 reference_id' },
            { k: 'ttsModel', type: 'select', label: '语音模型', options: TTS_MODELS.map((m) => [m, m]) },
            { k: 'speed', type: 'range', label: '语速', min: 0.5, max: 2, step: 0.05 },
        ],
        actions: [['test', '试听一句'], ['clear-cache', '清空语音缓存']],
        warn: true,
    },
    {
        title: '听',
        fields: [
            { k: 'autoPlay', type: 'check', label: '新消息自动播放' },
            { k: 'listenFirst', type: 'check', label: '先听后看', note: '打开时英文字幕默认收起，长按语音点「转英文」才显示。' },
            { k: 'slowRate', type: 'range', label: '慢放速度', min: 0.5, max: 0.95, step: 0.05 },
            { k: 'showNarr', type: 'check', label: '显示正文描写' },
        ],
    },
    {
        title: '说',
        fields: [
            { k: 'showMic', type: 'check', label: '显示语音输入按钮' },
            { k: 'asrEngine', type: 'select', label: '识别方式', options: [['fish', 'Fish Audio'], ['browser', '浏览器自带']] },
            { k: 'autoSend', type: 'check', label: '说完直接发送' },
        ],
        note: 'iPhone 上的 App 多半不让用麦克风。用不了时，点输入框，用键盘上的听写（麦克风键）说英文也一样。',
    },
    {
        title: '角色回复',
        fields: [
            { k: 'forceRules', type: 'check', label: '强制规则（覆盖预设）', note: '每次角色回复前，在提示词最后加一段规则：不准替你说话、做动作或做决定；不准翻译，台词后面不加中文翻译，也不写角色看你听不懂就用中文解释，听不懂时只能换更简单的英语再说一遍；只有角色本人说的话用双引号，NPC 说话用「」或写进叙述里，小手机只把角色本人的台词做成语音。' },
            { k: 'zhNarration', type: 'check', label: '旁白用中文，台词用英文', note: '正文的描写、动作一律用简体中文写，只有角色本人说的话用英文。' },
            { k: 'maxLines', type: 'number', label: '角色每次最多说几句', min: 0, max: 5, note: '默认 1：角色每次只说一句（可以长一点），说完就停下来等你回。填 0 就不限制，照预设来。' },
            { k: 'shortReply', type: 'check', label: '缩短正文（不管预设要求的字数）', note: '预设常要求每次写很多字。打开后只写几句描写，配合上面的句数，一来一回像聊天。想看长篇描写就关掉。' },
        ],
    },
    {
        title: '学习',
        fields: [
            { k: 'analysisModel', type: 'model', label: '分析用的模型' },
            { k: 'analysisModel', type: 'text', label: '或者直接填模型名', ph: '留空 = 和聊天用同一个模型', note: '地址和密钥沿用酒馆当前的 API 连接，只有模型单独选：点「拉取模型列表」再选，或者直接填模型名。查词、纠错、中英互转、出题、总结都走这个模型，每次单独发一条请求（不带聊天记录），和角色回复同时进行。只有酒馆连的是「聊天补全」类型的 API 才能单独选；文本补全会直接用聊天的模型。' },
            { k: 'analyzeMessages', type: 'check', label: '检查我发的句子' },
            { k: 'levelEvery', type: 'number', label: '每聊几句闯一关', min: 5, max: 100 },
            { k: 'reportEvery', type: 'number', label: '攒几个错误总结一次', min: 0, max: 200, note: '填 0 就只在你点的时候总结。' },
        ],
        actions: [['models', '拉取模型列表'], ['report', '现在总结一次'], ['retry', '重查没查到的词']],
    },
    {
        title: '数据',
        fields: [],
        actions: [['csv', '导出生词本（CSV）'], ['copy-csv', '复制生词本（CSV）']],
        note: `生词、收藏、错误和总结都存在酒馆的设置里，跟着酒馆的数据一起备份。<br>当前运行的版本：${VERSION}`,
    },
];

const roots = new Set();
let phoneRoot = null;

// ---------- Rendering ----------

function fieldHtml(f, st) {
    const note = f.note ? `<div class="${st ? 'ec-st-note' : 'ec-snote'}">${f.note}</div>` : '';
    const attrs = `data-k="${f.k}"`;
    if (f.type === 'check') {
        return st
            ? `<label class="checkbox_label"><input type="checkbox" ${attrs}> ${f.label}</label>${note}`
            : `<label class="ec-srow"><span class="ec-sl">${f.label}</span><input type="checkbox" class="ec-switch" ${attrs}></label>${note}`;
    }
    if (f.type === 'select' || f.type === 'model') {
        const opts = f.type === 'select' ? f.options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('') : '';
        const sel = `<select class="${st ? 'text_pole' : 'ec-in'}" ${attrs} ${f.type === 'model' ? 'data-model' : ''}>${opts}</select>`;
        return st
            ? `<label class="ec-st-field">${f.label}${sel}</label>${note}`
            : `<label class="ec-srow"><span class="ec-sl">${f.label}</span>${sel}</label>${note}`;
    }
    if (f.type === 'range') {
        const input = `<input type="range" min="${f.min}" max="${f.max}" step="${f.step}" ${attrs} data-num>`;
        return st
            ? `<label class="ec-st-field">${f.label} <b data-v="${f.k}"></b>${input}</label>${note}`
            : `<label class="ec-srow ec-scol"><span class="ec-sl">${f.label} <b data-v="${f.k}"></b></span>${input}</label>${note}`;
    }
    if (f.type === 'number') {
        const input = `<input type="number" class="${st ? 'text_pole' : 'ec-in'} ec-numin" min="${f.min}" max="${f.max}" ${attrs} data-num>`;
        return st
            ? `<label class="ec-st-field ec-st-inline">${f.label}${input}</label>${note}`
            : `<label class="ec-srow"><span class="ec-sl">${f.label}</span>${input}</label>${note}`;
    }
    const input = `<input type="${f.type}" class="${st ? 'text_pole' : 'ec-in'}" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(f.ph || '')}" ${attrs}>`;
    return st
        ? `<label class="ec-st-field">${f.label}${input}</label>${note}`
        : `<label class="ec-srow ec-scol"><span class="ec-sl">${f.label}</span>${input}</label>${note}`;
}

const WARN = '酒馆自带的 TTS 开着「自动朗读」，会和这里的语音一起响。去扩展里的 TTS 设置把它关掉。';

function groupsHtml(st) {
    return GROUPS.map((g) => {
        const fields = g.fields.map((f) => fieldHtml(f, st)).join('');
        const warn = g.warn ? `<div class="${st ? 'ec-st-warn' : 'ec-swarn'}" data-warn hidden>${WARN}</div>` : '';
        const actions = g.actions?.length
            ? `<div class="${st ? 'ec-st-row' : 'ec-sacts'}">${g.actions.map(([a, l]) => `<button class="${st ? 'menu_button' : 'ec-btn ec-sm ec-ghost'}" data-act="${a}">${l}</button>`).join('')}</div>`
            : '';
        const note = g.note ? `<div class="${st ? 'ec-st-note' : 'ec-snote'}">${g.note}</div>` : '';
        return st
            ? `<h4>${g.title}</h4>${fields}${warn}${actions}${note}`
            : `<div class="ec-gt">${g.title}</div><div class="ec-sgroup">${fields}${warn}${actions}${note}</div>`;
    }).join('');
}

const fmt = (v) => `${Number(v).toFixed(2).replace(/0$/, '')}x`;

// ---------- Sync ----------

function fillModels(sel) {
    const s = settings();
    const chat = chatModelName();
    const list = s.modelListFor === connectionKey() ? (s.modelList || []) : [];
    const cur = String(s.analysisModel || '');
    const opts = [['', `和聊天用的一样${chat ? `（${chat}）` : ''}`], ...list.map((m) => [m, m])];
    if (cur && !list.includes(cur)) opts.push([cur, cur]);
    sel.innerHTML = opts.map(([v, l]) => `<option value="${escapeHtml(v)}">${escapeHtml(l)}</option>`).join('');
    sel.value = cur;
}

async function pullModels() {
    try {
        notify('正在拉取模型列表…');
        const list = await listModels();
        const s = settings();
        s.modelList = list;
        s.modelListFor = connectionKey();
        save();
        syncAll();
        notify(`拉到 ${list.length} 个模型，在「分析用的模型」里选`, 'success');
    } catch (error) {
        notify(errorText(error), 'error');
    }
}

function syncRoot(root) {
    const s = settings();
    root.querySelectorAll('[data-k]').forEach((el) => {
        const k = el.dataset.k;
        if (el.dataset.model !== undefined) { fillModels(el); return; }
        if (el.type === 'checkbox') el.checked = !!s[k];
        else if (el !== document.activeElement) el.value = s[k] ?? '';
    });
    root.querySelectorAll('[data-v]').forEach((el) => { el.textContent = fmt(s[el.dataset.v]); });
    const builtIn = SillyTavern.getContext().extensionSettings?.tts;
    root.querySelectorAll('[data-warn]').forEach((el) => { el.hidden = !(builtIn?.enabled && builtIn?.auto_generation); });
}

const syncAll = () => roots.forEach(syncRoot);

// ---------- CSV ----------

function csv() {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
    const head = ['word', 'lemma', 'ipa', 'pos', 'meaning_zh', 'explanation_en', 'sentence', 'added', 'seen_again'];
    const rows = data().words.map((w) => [
        w.text, w.lemma, w.info?.ipa, w.info?.pos, w.info?.zh, w.info?.en, w.sentence, formatDate(w.addedAt), w.seen || 0,
    ].map(cell).join(','));
    return [head.join(','), ...rows].join('\r\n');
}

function downloadCsv() {
    if (!data().words.length) { notify('生词本还是空的'); return; }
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
    if (!data().words.length) { notify('生词本还是空的'); return; }
    try {
        await navigator.clipboard.writeText(csv());
        notify('已复制，可以粘到表格或 Anki 里', 'success');
    } catch (error) {
        notify(`复制失败：${errorText(error)}`, 'error');
    }
}

// ---------- Events ----------

function onInput(e) {
    const el = e.target.closest('[data-k]');
    if (!el) return;
    // Checkboxes, selects and sliders fire both events; numbers are read on change only.
    if (e.type === 'change' && el.type !== 'number') return;
    const s = settings();
    const k = el.dataset.k;
    if (el.type === 'checkbox') {
        s[k] = el.checked;
    } else if ('num' in el.dataset) {
        if (el.value === '') return;
        let v = Number(el.value);
        if (!Number.isFinite(v)) return;
        if (el.type === 'number') {
            if (e.type === 'input') return;
            v = Math.round(Math.max(Number(el.min), Math.min(Number(el.max), v)));
        }
        s[k] = v;
    } else {
        s[k] = el.value.trim();
    }
    save();
    syncAll();
    if (k === 'enabled') {
        if (!s.enabled) tts.stop();
        applyEnabled();
    }
    document.dispatchEvent(new CustomEvent('ec:settings-changed', { detail: { key: k } }));
}

async function onClick(e) {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'test') {
        try {
            await tts.speak('Hello! I am your English partner. Nice to meet you.', { owner: 'test' });
        } catch (error) {
            notify(errorText(error), 'error');
        }
    }
    if (act === 'clear-cache') {
        await tts.clearAudioCache();
        notify('语音缓存已清空');
    }
    if (act === 'models') pullModels();
    if (act === 'report') generateReport();
    if (act === 'retry') {
        const n = retryPending();
        notify(n ? `正在重查 ${n} 个词` : '没有要重查的词');
    }
    if (act === 'csv') downloadCsv();
    if (act === 'copy-csv') copyCsv();
    if (act === 'open') open('chat');
}

function bind(root) {
    roots.add(root);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onInput);
    root.addEventListener('click', onClick);
    syncRoot(root);
}

function mountDrawer() {
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host || document.getElementById('english_coach_settings')) return;
    host.insertAdjacentHTML('beforeend', `
    <div id="english_coach_settings" class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>English Coach 英语小手机 <small>v${VERSION}</small></b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content ec-st">
            <label class="checkbox_label"><input type="checkbox" data-k="enabled"> 启用（右侧出现小手机浮窗）</label>
            <div class="ec-st-row"><button class="menu_button" data-act="open">打开小手机</button></div>
            ${groupsHtml(true)}
        </div>
    </div>`);
    bind(document.getElementById('english_coach_settings'));
}

export function initSettingsUi() {
    phoneRoot = document.createElement('section');
    phoneRoot.innerHTML = `${header({ title: '设置' })}<div class="ec-body ec-pad ec-set">${groupsHtml(false)}</div>`;
    registerScreen('set', { el: phoneRoot, onShow: () => syncRoot(phoneRoot) });
    bind(phoneRoot);
    mountDrawer();

    // "Same as the chat" names the chat model, so refresh when the connection or model changes.
    const { eventSource, eventTypes } = SillyTavern.getContext();
    for (const type of ['CHATCOMPLETION_MODEL_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED', 'MAIN_API_CHANGED', 'ONLINE_STATUS_CHANGED']) {
        if (eventTypes[type]) eventSource.on(eventTypes[type], syncAll);
    }
}
