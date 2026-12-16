import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import {
  applyPronunciation,
  citGenerate,
  citHealth,
  citVoices,
  stripVoiceTags,
  validateVoiceTags,
} from '../src/voice/cit-client.js';
import { alignWordsToScript } from '../src/voice/align.js';
import { getFfmpegPath } from '../src/utils/paths.js';

function makeSineWavBuffer(sec = 1.5, sampleRate = 24000) {
  return execFileSync(getFfmpegPath(), [
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=${sampleRate}:duration=${sec}`,
    '-af', 'volume=0.25',
    '-f', 'wav', '-c:a', 'pcm_s16le', 'pipe:1',
  ], { stdio: ['ignore', 'pipe', 'ignore'] });
}

test('pronunciation dict replacement and tag validation/stripping', () => {
  const dict = {
    'AI Thực chiến': 'ây ai thực chiến',
    AI: 'ây ai',
    hackathon: 'hách ca thon',
    'NASA Space Apps Challenge': 'na xa',
  };
  const out = applyPronunciation('Đi học AI và thi hackathon NASA Space Apps Challenge!', dict);
  assert.equal(out, 'Đi học ây ai và thi hách ca thon na xa!');

  // Ensure Vietnamese "ai" ("who") is NOT replaced and no double replacement occurs
  const titleOut = applyPronunciation('Tôi là ai sau AI Thực chiến? Ai ngờ đi học AI lại vui thế!', dict);
  assert.equal(titleOut, 'Tôi là ai sau ây ai thực chiến? Ai ngờ đi học ây ai lại vui thế!');

  assert.equal(stripVoiceTags('Xin chào [cười] mọi người [nghỉ 1.5s] nhé'), 'Xin chào mọi người nhé');
  assert.equal(validateVoiceTags('Xin chào [cười]', { supportsEmotions: true }).length, 0);
  assert.ok(validateVoiceTags('Xin chào [cười]', { supportsEmotions: false }).length > 0);
  assert.ok(validateVoiceTags('Chờ [nghỉ 12s]', { supportsEmotions: true }).length > 0);
  assert.ok(validateVoiceTags('Lỗi [khóc]', { supportsEmotions: true }).length > 0);
});

test('alignWordsToScript maps whisper words onto locked script words with score and frame bounds', () => {
  const script = 'Hôm nay mình đi học AI Thực chiến.';
  const whisperWords = [
    { word: 'Hôm', start: 0.0, end: 0.25 },
    { word: 'nay', start: 0.26, end: 0.5 },
    { word: 'mình', start: 0.52, end: 0.8 },
    { word: 'đi', start: 0.82, end: 1.0 },
    { word: 'học', start: 1.02, end: 1.3 },
    { word: 'ây', start: 1.32, end: 1.5 },
    { word: 'Thực', start: 1.55, end: 1.85 },
    { word: 'chiến', start: 1.86, end: 2.2 },
  ];
  const res = alignWordsToScript(script, whisperWords, 2.3, 30);
  assert.ok(res.score >= 0.75, `expected score >= 0.75, got ${res.score}`);
  assert.equal(res.words.length, 8);
  assert.equal(res.words[0].text, 'Hôm');
  assert.equal(res.words[5].text, 'AI');
  assert.ok(res.words[5].startFrame >= res.words[4].endFrame - 2);
});

test('CIT mock server client handles health, voices, 503 retry, 400 invalid voice, and WAV response', async () => {
  const wavBuf = makeSineWavBuffer(1.2, 24000);
  let generateHits = 0;
  let lastBody = null;

  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', engine: 'mock-cit-v1', sample_rate: 24000, languages: ['vi'], supports_emotions: true }));
      return;
    }
    if (req.url === '/voices') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ voice_id: 'Trúc Ly' }, { voice_id: 'Hải Đăng' }]));
      return;
    }
    if (req.url === '/api/tts/generate' && req.method === 'POST') {
      let bodyStr = '';
      req.on('data', (c) => (bodyStr += c));
      req.on('end', () => {
        lastBody = JSON.parse(bodyStr);
        generateHits++;
        if (lastBody.voice_id === 'Sai Giọng') {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Voice not found');
          return;
        }
        if (generateHits === 1) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('Busy');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'X-Duration-Seconds': '1.2',
          'X-Sample-Rate': '24000',
          'X-AI-Generated': 'true',
        });
        res.end(wavBuf);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const h = await citHealth(baseUrl);
    assert.equal(h.ok, true);
    assert.equal(h.sampleRate, 24000);
    assert.equal(h.supportsVi, true);

    const v = await citVoices(baseUrl);
    assert.equal(v.length, 2);

    // 503 on first attempt, succeeds on retry
    const gen = await citGenerate({ baseUrl, text: 'Xin chào', voiceId: 'Trúc Ly' });
    assert.equal(generateHits, 2);
    assert.equal(lastBody.use_pronunciation_dict, false);
    assert.equal(gen.aiGenerated, true);
    assert.ok(gen.wavBuffer.length > 1000);

    // 400 error lists valid voices
    await assert.rejects(
      () => citGenerate({ baseUrl, text: 'Test', voiceId: 'Sai Giọng' }),
      /Trúc Ly/
    );
  } finally {
    server.close();
  }
});
