export const MODULE = 'englishCoach';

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
    readMode: 'quotes', // 'quotes' | 'all'
    slowRate: 0.75,
    listenFirst: true,
    // Voice input
    showMic: true,
    asrEngine: 'fish', // 'fish' | 'browser'
    asrModel: 'transcribe-2-pro',
    autoSend: false,
    // Analysis model (a SillyTavern connection profile)
    profileId: '',
    analyzeMessages: true,
    reportEvery: 20,
    // Notebook data
    data: {
        words: [],
        mistakes: [],
        reports: [],
        sinceReport: 0,
        checked: 0,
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
