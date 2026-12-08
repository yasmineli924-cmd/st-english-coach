import { settings } from './settings.js';
import { hash, toast } from './util.js';

// ---------- Audio cache (IndexedDB, falls back to memory) ----------

const DB_NAME = 'english-coach';
const STORE = 'audio';
const INDEX_KEY = 'englishCoach.audioIndex';
const MAX_CLIPS = 300;
const memoryCache = new Map();
let dbPromise = null;

function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
        try {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
    return dbPromise;
}

function readIndex() {
    try { return JSON.parse(localStorage.getItem(INDEX_KEY) || '[]'); } catch { return []; }
}

function writeIndex(list) {
    try { localStorage.setItem(INDEX_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

async function cacheGet(key) {
    if (memoryCache.has(key)) return memoryCache.get(key);
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
        try {
            const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
            req.onsuccess = () => {
                const v = req.result;
                resolve(v ? new Blob([v.buf], { type: v.type }) : null);
            };
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function cachePut(key, blob) {
    memoryCache.set(key, blob);
    if (memoryCache.size > 40) memoryCache.delete(memoryCache.keys().next().value);
    const db = await openDb();
    if (!db) return;
    const buf = await blob.arrayBuffer();
    try {
        const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
        store.put({ buf, type: blob.type }, key);
        const index = readIndex().filter((k) => k !== key);
        index.push(key);
        while (index.length > MAX_CLIPS) store.delete(index.shift());
        writeIndex(index);
    } catch { /* ignore */ }
}

export async function clearAudioCache() {
    memoryCache.clear();
    writeIndex([]);
    const db = await openDb();
    if (!db) return;
    try { db.transaction(STORE, 'readwrite').objectStore(STORE).clear(); } catch { /* ignore */ }
}

// ---------- Fish Audio ----------

export function apiBase() {
    return String(settings().apiBase || 'https://api.fish.audio').replace(/\/+$/, '');
}

export async function fishError(res) {
    let msg = `Fish Audio error ${res.status}`;
    try {
        const j = await res.json();
        msg += `: ${j.message || j.reason || JSON.stringify(j)}`;
    } catch { /* not JSON */ }
    if (res.status === 401) msg += ' — check the API key.';
    if (res.status === 402) msg += ' — no credit on this key; try the s3-pro-free model.';
    if (res.status === 429) msg += ' — too many requests at once, try again.';
    return msg;
}

export async function synthesize(text, speed) {
    const s = settings();
    if (!s.apiKey) throw new Error('Fish Audio API key is empty (Extensions → English Coach).');
    if (!s.voiceId) throw new Error('Voice ID is empty (Extensions → English Coach).');
    const sp = Number(speed ?? s.speed) || 1;
    const key = hash([s.ttsModel, s.voiceId, sp, text].join('|'));
    const cached = await cacheGet(key);
    if (cached) return cached;

    const res = await fetch(`${apiBase()}/v1/tts`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${s.apiKey}`,
            'Content-Type': 'application/json',
            'model': s.ttsModel,
        },
        body: JSON.stringify({
            text,
            reference_id: s.voiceId,
            format: 'mp3',
            mp3_bitrate: 128,
            latency: 'balanced',
            normalize: true,
            prosody: { speed: sp },
        }),
    });
    if (!res.ok) throw new Error(await fishError(res));
    const raw = await res.blob();
    if (!raw.size) throw new Error('Fish Audio returned empty audio.');
    const type = (res.headers.get('content-type') || '').startsWith('audio/') ? res.headers.get('content-type') : 'audio/mpeg';
    const blob = new Blob([raw], { type });
    cachePut(key, blob);
    return blob;
}

// ---------- Player (one reused <audio>, unlocked on the first tap for iOS) ----------

const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
const audio = new Audio();
audio.preload = 'auto';
audio.setAttribute('playsinline', '');
audio.playsInline = true;

let unlocked = false;
let pending = null;
let objectUrl = null;
let token = 0;
const state = { owner: null, loading: null };
const listeners = new Set();

function notify() {
    for (const fn of listeners) {
        try { fn({ ...state }); } catch { /* ignore */ }
    }
}

export function onPlayerState(fn) {
    listeners.add(fn);
}

export function installAudioUnlock() {
    const unlock = () => {
        if (unlocked) {
            if (pending) {
                const run = pending;
                pending = null;
                run();
            }
            return;
        }
        if (state.owner || state.loading) return;
        audio.src = SILENT_WAV;
        audio.play().then(() => {
            audio.pause();
            unlocked = true;
            if (pending) {
                const run = pending;
                pending = null;
                run();
            }
        }).catch(() => { /* try again on the next tap */ });
    };
    for (const type of ['pointerdown', 'touchend', 'keydown']) {
        document.addEventListener(type, unlock, { capture: true, passive: true });
    }
}

audio.addEventListener('ended', () => {
    state.owner = null;
    notify();
});

export function stop() {
    token++;
    audio.pause();
    if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
    }
    state.owner = null;
    state.loading = null;
    notify();
}

export function isPlaying(owner) {
    return state.owner === owner || state.loading === owner;
}

async function playBlob(blob, rate, owner) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(blob);
    audio.src = objectUrl;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
    audio.preservesPitch = true;
    audio.webkitPreservesPitch = true;
    state.owner = owner;
    state.loading = null;
    notify();
    try {
        await audio.play();
    } catch (error) {
        if (error?.name === 'NotAllowedError') {
            pending = () => audio.play().catch(() => { });
            toast('Tap anywhere to turn on audio.', 'warning');
        } else {
            state.owner = null;
            notify();
            throw error;
        }
    }
}

/** Synthesizes (or loads from cache) and plays text. `owner` identifies the UI that started it. */
export async function speak(text, { rate = 1, owner = 'speak' } = {}) {
    if (!text) return;
    stop();
    const my = token;
    state.loading = owner;
    notify();
    try {
        const blob = await synthesize(text);
        if (my !== token) return;
        await playBlob(blob, rate, owner);
    } catch (error) {
        if (my === token) {
            state.loading = null;
            notify();
        }
        throw error;
    }
}
