import { settings } from './settings.js';
import { apiBase, fishError, stop as stopAudio } from './tts.js';
import { errorText, toast } from './util.js';

const SpeechRecognitionImpl = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;

let recording = null; // { kind, stop: () => Promise<void> }
let voiceFlag = false;

const MIC_DENIED = 'Microphone access is blocked in this app. On iPhone, use the dictation key on the English keyboard instead.';

/** True once if the last text put into the input box came from voice input. */
export function consumeVoiceFlag() {
    const v = voiceFlag;
    voiceFlag = false;
    return v;
}

function micButton() {
    return document.getElementById('ec_mic');
}

function setRecordingUi(on, busy = false) {
    const btn = micButton();
    if (!btn) return;
    btn.classList.toggle('ec-recording', on);
    btn.classList.toggle('ec-busy', busy);
    btn.classList.toggle('fa-microphone', !on && !busy);
    btn.classList.toggle('fa-stop', on);
    btn.classList.toggle('fa-spinner', busy);
    btn.classList.toggle('fa-spin', busy);
    btn.title = on ? 'Stop and transcribe' : busy ? 'Transcribing…' : 'Voice input';
}

function insertText(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) {
        toast('Nothing was recognized. Try again.', 'warning');
        return;
    }
    const ta = document.getElementById('send_textarea');
    if (!ta) return;
    const current = ta.value.replace(/\s+$/, '');
    ta.value = current ? `${current} ${clean}` : clean;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    voiceFlag = true;
    if (settings().autoSend) {
        document.getElementById('send_but')?.click();
    } else {
        ta.focus();
    }
}

// ---------- Fish Audio ASR ----------

function pickMime() {
    if (!globalThis.MediaRecorder?.isTypeSupported) return '';
    return ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']
        .find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

export async function transcribeBlob(blob) {
    const s = settings();
    if (!s.apiKey) throw new Error('Fish Audio API key is empty (Extensions → English Coach).');
    const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : blob.type.includes('wav') ? 'wav' : 'webm';
    const form = new FormData();
    form.append('audio', blob, `speech.${ext}`);
    form.append('language', 'en');
    form.append('ignore_timestamps', 'true');
    form.append('tag_audio_events', 'false');
    const res = await fetch(`${apiBase()}/v1/asr`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${s.apiKey}`, 'model': s.asrModel },
        body: form,
    });
    if (!res.ok) throw new Error(await fishError(res));
    const json = await res.json();
    return String(json.text || '').replace(/<\|speaker:\d+\|>/g, '').replace(/\[[^\]]*\]/g, '').trim();
}

async function startFish() {
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) throw new Error(MIC_DENIED);
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
        throw new Error(error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? MIC_DENIED : `Microphone error: ${errorText(error)}`);
    }
    const mime = pickMime();
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    recorder.ondataavailable = (e) => e.data?.size && chunks.push(e.data);
    recorder.start();
    return {
        kind: 'fish',
        async stop() {
            await new Promise((resolve) => {
                recorder.onstop = resolve;
                recorder.stop();
            });
            stream.getTracks().forEach((t) => t.stop());
            const blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/webm' });
            if (blob.size < 1000) {
                toast('The recording was too short.', 'warning');
                return;
            }
            setRecordingUi(false, true);
            try {
                insertText(await transcribeBlob(blob));
            } finally {
                setRecordingUi(false, false);
            }
        },
    };
}

// ---------- Browser speech recognition ----------

function startBrowser() {
    if (!SpeechRecognitionImpl) throw new Error('This app has no built-in speech recognition. Switch the engine to Fish Audio, or use keyboard dictation.');
    const rec = new SpeechRecognitionImpl();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.continuous = true;
    let finalText = '';
    let done;
    const ended = new Promise((resolve) => { done = resolve; });
    rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) finalText += `${e.results[i][0].transcript} `;
        }
    };
    rec.onerror = (e) => {
        const msg = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? MIC_DENIED
            : e.error === 'network' ? 'Speech recognition needs a network connection to its provider (Google in Chrome). Try the Fish Audio engine.'
                : `Speech recognition error: ${e.error}`;
        if (e.error !== 'aborted' && e.error !== 'no-speech') toast(msg, 'error');
    };
    rec.onend = () => done();
    rec.start();
    return {
        kind: 'browser',
        async stop() {
            rec.stop();
            await ended;
            insertText(finalText);
        },
    };
}

// ---------- Button ----------

async function toggle() {
    if (micButton()?.classList.contains('ec-busy')) return;
    if (recording) {
        const current = recording;
        recording = null;
        setRecordingUi(false);
        try {
            await current.stop();
        } catch (error) {
            toast(errorText(error), 'error');
        }
        return;
    }
    stopAudio();
    try {
        recording = settings().asrEngine === 'browser' ? startBrowser() : await startFish();
        setRecordingUi(true);
    } catch (error) {
        recording = null;
        setRecordingUi(false);
        toast(errorText(error), 'error');
    }
}

export function updateMicVisibility() {
    const btn = micButton();
    if (btn) btn.style.display = settings().enabled && settings().showMic ? '' : 'none';
}

export function initAsr() {
    if (micButton()) return;
    const sendBut = document.getElementById('send_but');
    if (!sendBut) return;
    const btn = document.createElement('div');
    btn.id = 'ec_mic';
    btn.className = 'fa-solid fa-microphone interactable';
    btn.title = 'Voice input';
    btn.tabIndex = 0;
    btn.addEventListener('click', toggle);
    sendBut.before(btn);
    updateMicVisibility();
}
