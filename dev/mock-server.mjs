// Local mock of Fish Audio (TTS/ASR) and an OpenAI-compatible LLM, for testing
// the English Coach extension without real API keys. Not loaded by SillyTavern.
// Run: node dev/mock-server.mjs   (listens on http://127.0.0.1:5055)
import http from 'node:http';

const PORT = 5055;

function cors(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type,model');
}

function readBody(req) {
    return new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks)));
    });
}

// A short sine-tone WAV whose length grows with the text length (max 3 s).
function toneWav(seconds) {
    const rate = 16000;
    const n = Math.floor(rate * seconds);
    const buf = Buffer.alloc(44 + n * 2);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) {
        buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 3000), 44 + i * 2);
    }
    return buf;
}

// Shaped like a typical Chinese preset: reasoning, the story in <content>, then a status block.
const CHARACTER_REPLY = '<thinking>\n用户刚进咖啡店。Leo 应该先打招呼，"Hello there" 这句放在开头。\n</thinking>\n'
    + '<content>\nLeo 笑着指了指窗外。\n"Hello! What a nice day, isn\'t it?"\n'
    + '店员在柜台后面喊道："Next customer, please!"\n'
    + '他拿起一个纸杯，晃了晃：“要不要来杯咖啡？我请客。”\n他耐心地等你回答。\n</content>\n'
    + '<StatusBlock>\n时间：上午10点\n地点：咖啡店\n"not a line"\n</StatusBlock>';

function llmReply(messages) {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const user = messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    if (system.includes('[EC:define]')) {
        const word = (user.match(/Word or phrase: "([^"]+)"/) || [])[1] || 'word';
        return JSON.stringify({ lemma: word.toLowerCase(), ipa: '/mɑk/', pos: 'n.', zh: `「${word}」的语境释义`, zh_more: '其他义项', en: `simple meaning of ${word}`, note: '常见搭配示例' });
    }
    if (system.includes('[EC:check]')) {
        if (/yesterday/i.test(user) && /\bgo\b/i.test(user)) {
            return '```json\n' + JSON.stringify({ errors: [{ wrong: 'go', right: 'went', type: 'tense', point: '一般过去时', explain: '说昨天发生的事要用过去式 went。' }], corrected: 'I went to the market yesterday.' }) + '\n```';
        }
        return JSON.stringify({ errors: [], corrected: '' });
    }
    if (system.includes('[EC:report]')) {
        return '## 常犯错误\n- 时态：说过去的事仍用现在时（1 次），如 go → went。\n\n## 语法点梳理\n**一般过去时**：动作发生在过去时用过去式。\n- I went to the park yesterday.\n\n## 需要注意\n- 句子里有 yesterday、last week 时检查动词。\n\n## 练习\n1. I bought a coffee this morning.（我今天早上买了杯咖啡。）';
    }
    if (system.includes('[EC:quiz]')) {
        const lines = [...user.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => ({ n: Number(m[1]), t: m[2] }));
        const qs = lines.slice(0, 4).map((l) => {
            const w = (l.t.match(/[A-Za-z']{4,}/g) || ['word'])[0];
            return {
                type: 'listen-choose', line: l.n,
                options: [l.t, l.t.replace(w, 'other'), `${l.t} Right?`, 'I have no idea.'],
                alt: { type: 'listen-blank', line: l.n, blank: w, options: [w, 'water', 'later', 'butter'] },
            };
        });
        qs.push({ type: 'zh2en', zh: '咖啡', options: ['coffee', 'copy', 'toffee', 'cough'], alt: { type: 'en2zh', word: 'coffee', line: 1, options: ['咖啡', '复印', '太妃糖', '咳嗽'] } });
        return JSON.stringify({ questions: qs });
    }
    if (system.includes('[EC:english]')) {
        return 'Want a cup of coffee? It\'s on me.';
    }
    if (system.includes('[EC:translate]')) {
        return '莱奥微笑着指向窗户。“你好！今天天气真好，不是吗？”';
    }
    return CHARACTER_REPLY;
}

const server = http.createServer(async (req, res) => {
    cors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const body = await readBody(req);

    if (url.pathname === '/v1/tts' && req.method === 'POST') {
        const auth = req.headers.authorization || '';
        if (!auth.startsWith('Bearer ')) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ status: 401, message: 'missing key' })); }
        let json = {};
        try { json = JSON.parse(body.toString('utf8')); } catch { /* ignore */ }
        console.log(`[mock] TTS model=${req.headers.model} voice=${json.reference_id} speed=${json.prosody?.speed} text=${JSON.stringify(json.text)}`);
        const wav = toneWav(Math.min(3, 0.4 + String(json.text || '').length / 60));
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        return res.end(wav);
    }

    if (url.pathname === '/v1/asr' && req.method === 'POST') {
        console.log(`[mock] ASR model=${req.headers.model} content-type=${req.headers['content-type']} bytes=${body.length}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ text: 'I go to the market yesterday.', duration: 1.5, segments: [] }));
    }

    if (url.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }, { id: 'mock-fast', object: 'model' }] }));
    }

    if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
        let json = {};
        try { json = JSON.parse(body.toString('utf8')); } catch { /* ignore */ }
        const messages = Array.isArray(json.messages) ? json.messages : [];
        const content = llmReply(messages);
        const tag = (messages.find((m) => m.role === 'system')?.content.match(/\[EC:\w+\]/) || ['chat'])[0];
        const rulesAt = messages.findIndex((m) => String(m.content).includes('English practice rules'));
        const rules = rulesAt < 0 ? 'none' : `${rulesAt + 1}/${messages.length} role=${messages[rulesAt].role}`;
        console.log(`[mock] LLM ${tag} model=${json.model} stream=${!!json.stream} max_tokens=${json.max_tokens} rules=${rules}`);
        if (json.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
            // Slow enough to see voice lines start while the reply is still being written.
            for (const piece of content.match(/[\s\S]{1,8}/g)) {
                res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: piece } }] })}\n\n`);
                await new Promise((r) => setTimeout(r, 150));
            }
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', model: 'mock-model', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }));
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(PORT, '127.0.0.1', () => console.log(`[mock] listening on http://127.0.0.1:${PORT}`));
