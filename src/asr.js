import { settings } from './settings.js';
import { apiBase, fishError, stop as stopAudio } from './tts.js';
import { errorText } from './util.js';

const SpeechRecognitionImpl = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;

export const MIC_DENIED = '这个 App 不让用麦克风。在 iPhone 上可以点输入框，用英文键盘上的听写（麦克风键）说话。';

let recording = null; // { stop: () => Promise<string>, cancel: () => void }
let voiceFlag = false;

/** True once if the last message sent came from voice input. */
export function consumeVoiceFlag() {
    const v = voiceFlag;
    voiceFlag = false;
    return v;
}

export function markVoice() {
    voiceFlag = true;
}

export const isRecording = () => !!recording;

// ---------- Fish Audio ASR ----------

function pickMime() {
    if (!globalThis.MediaRecorder?.isTypeSupported) return '';
    return ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']
        .find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

export async function transcribeBlob(blob) {
    const s = settings();
    if (!s.apiKey) throw new Error('还没填 Fish Audio 的 API Key（小手机 → 设置）');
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
        throw new Error(error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? MIC_DENIED : `麦克风出错：${errorText(error)}`);
    }
    const mime = pickMime();
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    recorder.ondataavailable = (e) => e.data?.size && chunks.push(e.data);
    recorder.start();
    const finish = () => new Promise((resolve) => {
        recorder.onstop = resolve;
        try { recorder.stop(); } catch { resolve(); }
    }).finally(() => stream.getTracks().forEach((t) => t.stop()));
    return {
        async stop() {
            await finish();
            const blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/webm' });
            if (blob.size < 1000) return '';
            return transcribeBlob(blob);
        },
        cancel() { finish(); },
    };
}

// ---------- Browser speech recognition ----------

function startBrowser() {
    if (!SpeechRecognitionImpl) throw new Error('这个 App 没有自带的语音识别，请在设置里改用 Fish Audio，或者用键盘听写。');
    const rec = new SpeechRecognitionImpl();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.continuous = true;
    let finalText = '';
    let failure = null;
    let done;
    const ended = new Promise((resolve) => { done = resolve; });
    rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) finalText += `${e.results[i][0].transcript} `;
        }
    };
    rec.onerror = (e) => {
        if (e.error === 'aborted' || e.error === 'no-speech') return;
        failure = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? MIC_DENIED
            : e.error === 'network' ? '浏览器的语音识别要联网才能用，可以在设置里改用 Fish Audio。'
                : `语音识别出错：${e.error}`;
    };
    rec.onend = () => done();
    rec.start();
    return {
        async stop() {
            rec.stop();
            await ended;
            if (failure) throw new Error(failure);
            return finalText.trim();
        },
        cancel() { try { rec.abort(); } catch { /* ignore */ } },
    };
}

// ---------- Public API ----------

export async function startRecording() {
    if (recording) return;
    stopAudio();
    recording = settings().asrEngine === 'browser' ? startBrowser() : await startFish();
}

/** Stops recording and returns the recognized text ('' when nothing was heard). */
export async function stopRecording() {
    const current = recording;
    recording = null;
    if (!current) return '';
    const text = await current.stop();
    return String(text || '').replace(/\s+/g, ' ').trim();
}

export function cancelRecording() {
    const current = recording;
    recording = null;
    current?.cancel();
}
