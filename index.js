import { settings, save } from './src/settings.js';
import { installAudioUnlock, speak, stop, clearAudioCache } from './src/tts.js';
import { initMessages, processAll } from './src/messages.js';
import { initLongPress } from './src/vocab.js';
import { initAsr, updateMicVisibility } from './src/asr.js';
import { initMistakes, generateReport } from './src/mistakes.js';
import { openNotebook } from './src/notebook.js';
import { errorText, escapeHtml, toast } from './src/util.js';

const TTS_MODELS = ['s3-pro', 's3-pro-free', 's2.1-pro', 's2-pro', 's1'];

function applyBodyClasses() {
    const s = settings();
    document.body.classList.toggle('ec-on', !!s.enabled);
    document.body.classList.toggle('ec-listen-first', !!s.enabled && !!s.listenFirst);
}

function settingsHtml() {
    const s = settings();
    const opt = (value, label, current) => `<option value="${value}" ${value === current ? 'selected' : ''}>${label}</option>`;
    return `
    <div id="english_coach_settings" class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>English Coach</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content ec-settings">
            <label class="checkbox_label"><input type="checkbox" data-k="enabled"> Enabled</label>

            <h4>Fish Audio</h4>
            <label>API key <input class="text_pole" type="password" autocomplete="off" data-k="apiKey" placeholder="sk-fish-..."></label>
            <label>Voice ID <input class="text_pole" type="text" autocomplete="off" data-k="voiceId" placeholder="reference_id of the voice"></label>
            <label>TTS model
                <select class="text_pole" data-k="ttsModel">${TTS_MODELS.map((m) => opt(m, m, s.ttsModel)).join('')}</select></label>
            <label>Voice speed <span class="ec-val" data-v="speed"></span>
                <input type="range" min="0.5" max="2" step="0.05" data-k="speed" data-num></label>
            <div class="ec-row"><button class="menu_button" data-act="test">Test voice</button>
                <button class="menu_button" data-act="clear-cache">Clear audio cache</button></div>
            <div class="ec-warn" data-warn="tts" hidden>The built-in TTS auto-play is on. Turn it off in the TTS settings, or both voices will play.</div>

            <h4>Listening</h4>
            <label class="checkbox_label"><input type="checkbox" data-k="autoPlay"> Auto-play new replies</label>
            <label class="checkbox_label"><input type="checkbox" data-k="listenFirst"> Listen first (hide the text until you tap Text)</label>
            <label>Read aloud
                <select class="text_pole" data-k="readMode">
                    ${opt('quotes', 'Only dialogue in quotes', s.readMode)}
                    ${opt('all', 'Whole reply (skip *actions*)', s.readMode)}
                </select></label>
            <label>Slow speed <span class="ec-val" data-v="slowRate"></span>
                <input type="range" min="0.5" max="0.95" step="0.05" data-k="slowRate" data-num></label>

            <h4>Voice input</h4>
            <label class="checkbox_label"><input type="checkbox" data-k="showMic"> Show the microphone button</label>
            <label>Engine
                <select class="text_pole" data-k="asrEngine">
                    ${opt('fish', 'Fish Audio', s.asrEngine)}
                    ${opt('browser', 'Browser speech recognition', s.asrEngine)}
                </select></label>
            <label class="checkbox_label"><input type="checkbox" data-k="autoSend"> Send right after recognition</label>

            <h4>Notebook</h4>
            <label>Analysis connection profile
                <select class="text_pole" id="ec_profile"></select></label>
            <div class="ec-muted">Used for word meanings, mistake checks, reports and translations. Create it in the Connection Profiles panel.</div>
            <label class="checkbox_label"><input type="checkbox" data-k="analyzeMessages"> Check my messages for mistakes</label>
            <label>Write a report every <input class="text_pole ec-num" type="number" min="0" max="200" data-k="reportEvery" data-num> new mistakes (0 = manual)</label>
            <div class="ec-row"><button class="menu_button" data-act="notebook">Open notebook</button>
                <button class="menu_button" data-act="report">Write a report now</button></div>
        </div>
    </div>`;
}

function syncSettingsUi(root) {
    const s = settings();
    root.querySelectorAll('[data-k]').forEach((el) => {
        const k = el.dataset.k;
        if (el.type === 'checkbox') el.checked = !!s[k];
        else el.value = s[k] ?? '';
    });
    root.querySelectorAll('[data-v]').forEach((el) => { el.textContent = `${s[el.dataset.v]}x`; });
    const tts = SillyTavern.getContext().extensionSettings?.tts;
    root.querySelector('[data-warn="tts"]').hidden = !(tts?.enabled && tts?.auto_generation);
}

function mountSettings() {
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host || document.getElementById('english_coach_settings')) return;
    host.insertAdjacentHTML('beforeend', settingsHtml());
    const root = document.getElementById('english_coach_settings');
    syncSettingsUi(root);

    root.addEventListener('input', (e) => {
        const el = e.target.closest('[data-k]');
        if (!el) return;
        const s = settings();
        const k = el.dataset.k;
        if (el.type === 'checkbox') s[k] = el.checked;
        else if ('num' in el.dataset) s[k] = Number(el.value);
        else s[k] = el.value.trim();
        save();
        syncSettingsUi(root);
        applyBodyClasses();
        updateMicVisibility();
        if (k === 'slowRate' || k === 'enabled') processAll();
        if (k === 'enabled' && !s.enabled) stop();
    });

    root.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'test') {
            try {
                await speak('Hello! I am your English partner. Nice to meet you.', { owner: 'test' });
            } catch (error) {
                toast(errorText(error), 'error');
            }
        }
        if (act === 'clear-cache') { await clearAudioCache(); toast('Audio cache cleared.'); }
        if (act === 'notebook') openNotebook();
        if (act === 'report') generateReport();
    });

    const sel = root.querySelector('#ec_profile');
    fillProfiles(sel);
    // Refresh whenever the list is opened, so profiles created later show up.
    sel.addEventListener('pointerdown', () => fillProfiles(sel));
    sel.addEventListener('focus', () => fillProfiles(sel));
    sel.addEventListener('change', () => {
        settings().profileId = sel.value;
        save();
    });
    const { eventSource, eventTypes } = SillyTavern.getContext();
    for (const type of ['CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_DELETED']) {
        if (eventTypes[type]) eventSource.on(eventTypes[type], () => fillProfiles(sel));
    }
}

function fillProfiles(sel) {
    const ctx = SillyTavern.getContext();
    const service = ctx.ConnectionManagerRequestService;
    const profiles = ctx.extensionSettings?.connectionManager?.profiles || [];
    const current = settings().profileId;
    const usable = profiles.filter((p) => {
        try { return service ? service.isProfileSupported(p) : true; } catch { return false; }
    });
    sel.innerHTML = '<option value="">— none —</option>'
        + usable.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');
    sel.value = usable.some((p) => p.id === current) ? current : '';
}

function mountMenu() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('ec_menu_notebook')) return;
    const item = document.createElement('div');
    item.id = 'ec_menu_notebook';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = '<div class="fa-solid fa-book extensionsMenuExtensionButton"></div><span>English Notebook</span>';
    item.addEventListener('click', () => openNotebook());
    menu.appendChild(item);
}

function registerCommands() {
    const { SlashCommandParser, SlashCommand } = SillyTavern.getContext();
    if (!SlashCommandParser || !SlashCommand) return;
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'notebook',
        callback: () => { openNotebook(); return ''; },
        helpString: 'Open the English Coach notebook.',
    }));
}

jQuery(async () => {
    settings();
    applyBodyClasses();
    mountSettings();
    mountMenu();
    registerCommands();
    installAudioUnlock();
    initMessages();
    initLongPress();
    initAsr();
    initMistakes();
    processAll();
    console.log('[English Coach] loaded');
});
