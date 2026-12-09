export const MODULE = 'englishCoach';
// Keep in step with manifest.json; shown in the settings so the running version can be checked.
export const VERSION = '0.4.3';

const DEFAULTS = {
    enabled: true,
    // Fish Audio
    apiBase: 'https://api.fish.audio',
    apiKey: '',
    voiceId: '',
    ttsModel: 's3-pro',
    speed: 1.0,
    // Listening
    autoPlay: true,
    slowRate: 0.75,
    listenFirst: true,
    showNarr: true,
    // Voice input
    showMic: true,
    asrEngine: 'fish', // 'fish' | 'browser'
    asrModel: 'transcribe-2-pro',
    autoSend: false,
    // Rules added to every character reply: no speaking for the user, no translations
    forceRules: true,
    // How many lines the character may say per reply (0 = as the preset says), and ignore the preset's length
    maxLines: 1,
    shortReply: true,
    // Narration in Chinese, the character's spoken words in English
    zhNarration: true,
    // Analysis model on the chat's own connection (same URL and key): '' = the chat model
    analysisModel: '',
    modelList: [],
    modelListFor: '',
    analyzeMessages: true,
    reportEvery: 20,
    levelEvery: 20,
    // Floating button position (fraction of the window height)
    fabTop: 0.62,
    // Notebook data
    data: {
        words: [],
        mistakes: [],
        reports: [],
        favs: [],
        sinceReport: 0,
        checked: 0,
        stats: { day: '', heard: 0, saved: 0, streak: 0, lastDay: '' },
    },
};

export function settings() {
    const { extensionSettings } = SillyTavern.getContext();
    if (!extensionSettings[MODULE] || typeof extensionSettings[MODULE] !== 'object') {
        extensionSettings[MODULE] = structuredClone(DEFAULTS);
    }
    const s = extensionSettings[MODULE];
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (s[key] === undefined) s[key] = structuredClone(value);
    }
    for (const [key, value] of Object.entries(DEFAULTS.data)) {
        if (s.data[key] === undefined) s.data[key] = structuredClone(value);
    }
    return s;
}

export function data() {
    return settings().data;
}

export function save() {
    SillyTavern.getContext().saveSettingsDebounced();
}

// ---------- Daily stats for the home screen ----------

function dayKey(ts = Date.now()) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function stats() {
    const st = data().stats;
    const today = dayKey();
    if (st.day !== today) {
        st.day = today;
        st.heard = 0;
        st.saved = 0;
    }
    if (st.lastDay && st.lastDay !== today && st.lastDay !== dayKey(Date.now() - 864e5)) st.streak = 0;
    return st;
}

export function addStat(key, n = 1) {
    const st = stats();
    st[key] = (st[key] || 0) + n;
    const today = dayKey();
    if (st.lastDay !== today) {
        st.streak = (st.lastDay === dayKey(Date.now() - 864e5) ? (st.streak || 0) : 0) + 1;
        st.lastDay = today;
    }
    save();
}
