import { settings } from './src/settings.js';
import { installAudioUnlock } from './src/tts.js';
import { initMistakes } from './src/mistakes.js';
import { buildPhone, open } from './src/phone.js';
import { initHome } from './src/home.js';
import { initChat } from './src/chatview.js';
import { initApps } from './src/apps.js';
import { initQuiz } from './src/quizview.js';
import { initSettingsUi } from './src/settings-ui.js';
import { retryPending } from './src/vocab.js';
import { hasProfile } from './src/llm.js';
import { initRules } from './src/rules.js';

/** Words saved while no model was connected get their meanings once one is (once per session). */
function defineWhenConnected() {
    const { eventSource, eventTypes } = SillyTavern.getContext();
    let done = false;
    const tryNow = () => {
        if (done || !hasProfile()) return;
        done = true;
        retryPending();
    };
    if (eventTypes.ONLINE_STATUS_CHANGED) eventSource.on(eventTypes.ONLINE_STATUS_CHANGED, tryNow);
    tryNow();
}

function mountMenu() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('ec_menu_phone')) return;
    const item = document.createElement('div');
    item.id = 'ec_menu_phone';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = '<div class="fa-solid fa-mobile-screen-button extensionsMenuExtensionButton"></div><span>英语小手机</span>';
    item.addEventListener('click', () => open('chat'));
    menu.appendChild(item);
}

function registerCommands() {
    const { SlashCommandParser, SlashCommand } = SillyTavern.getContext();
    if (!SlashCommandParser || !SlashCommand) return;
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'phone',
        callback: () => { open('chat'); return ''; },
        helpString: '打开英语小手机。',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'notebook',
        callback: () => { open('words'); return ''; },
        helpString: '打开英语小手机里的生词本。',
    }));
}

jQuery(async () => {
    settings();
    buildPhone();
    initHome();
    initChat();
    initApps();
    initQuiz();
    initSettingsUi();
    installAudioUnlock();
    initMistakes();
    mountMenu();
    registerCommands();
    defineWhenConnected();
    initRules();
    console.log('[English Coach] loaded');
});
