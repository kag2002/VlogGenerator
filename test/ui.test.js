import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUiServer, slugifyProjectId } from '../src/ui/server.js';
import {
  DEFAULT_STYLE_ID,
  PROSODY_PRESETS as CANONICAL_PROSODY,
  getStylePreset,
  listProsodyPresets,
  listStylePresets,
  loadThemeForStyle,
} from '../src/styles/presets.js';
import { PROSODY_PRESETS as VOICE_PROSODY } from '../src/stages/voice.js';
import { AGENT_PROVIDER_ORDER, detectAgentProvider, listAgentProviders } from '../src/agents/adapter.js';
import { evaluateChallengeCompliance, normalizeHashtags, parseChallengeBrief } from '../src/challenge/challenge.js';
import { validateDeliverables } from '../src/stages/deliver.js';
import { VLOG_DIR, getProjectDir } from '../src/utils/paths.js';

test('Style presets provide valid themes and guidance', () => {
  const presets = listStylePresets();
  assert.ok(presets.length >= 4);
  assert.equal(getStylePreset('unknown-id').id, DEFAULT_STYLE_ID);
  const travelTheme = loadThemeForStyle('travel-highlight');
  assert.equal(travelTheme.name, 'travel-highlight');
  assert.equal(travelTheme.colors.accentYellow, '#fdba74');
  assert.equal(slugifyProjectId('Chuyến đi Đà Lạt 2026!'), 'chuyen-di-da-lat-2026');
});

test('Local Web UI server serves modular assets, styles, media scan, project lifecycle, cues, and feedback resolve', async () => {
  const server = createUiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const tmpSrc = fs.mkdtempSync(path.join(os.tmpdir(), 'vlog-ui-src-'));
  fs.writeFileSync(path.join(tmpSrc, 'clip1.mp4'), 'fake-mp4');
  fs.writeFileSync(path.join(tmpSrc, 'photo1.jpg'), 'fake-jpg');
  const testProjId = `ui-test-${Date.now()}`;

  try {
    // 1. Static assets
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Vlog <span>Studio</span>'));
    assert.ok(html.includes('/assets/styles.css'));
    assert.ok(html.includes('/assets/app.js'));

    const cssRes = await fetch(`${base}/assets/styles.css`);
    assert.equal(cssRes.status, 200);
    assert.ok((await cssRes.text()).includes('.workspace-split'));

    const jsRes = await fetch(`${base}/assets/app.js`);
    assert.equal(jsRes.status, 200);
    assert.ok((await jsRes.text()).includes('runFullPipeline'));

    // 2. Styles API
    const stylesRes = await fetch(`${base}/api/styles`);
    assert.equal(stylesRes.status, 200);
    const stylesData = await stylesRes.json();
    assert.equal(stylesData.defaultStyle, 'vlog-vui-ve');
    assert.ok(stylesData.styles.some((s) => s.id === 'vlog-vui-ve'));

    // 3. Media scan API (valid + invalid)
    const scanOk = await fetch(`${base}/api/media/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: tmpSrc }),
    }).then((r) => r.json());
    assert.equal(scanOk.ok, true);
    assert.equal(scanOk.videos, 1);
    assert.equal(scanOk.images, 1);
    assert.equal(scanOk.total, 2);

    const scanBad = await fetch(`${base}/api/media/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: path.join(tmpSrc, 'does-not-exist') }),
    }).then((r) => r.json());
    assert.equal(scanBad.ok, false);

    // 4. Create project via POST /api/projects
    const createRes = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: testProjId,
        title: 'Vlog Cuối Tuần Vui Vẻ',
        source: tmpSrc,
        style: 'vlog-vui-ve',
        idea: 'Kể chuyện đi chơi cùng nhóm bạn, nhịp vui tươi.',
        aspect: '16:9',
        target: '4m',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.id, testProjId);
    assert.equal(created.state.config.style, 'vlog-vui-ve');

    // 5. Fetch project detail & check brief + blockers
    const detail = await fetch(`${base}/api/projects/${testProjId}`).then((r) => r.json());
    assert.equal(detail.stylePreset.id, 'vlog-vui-ve');
    assert.ok(detail.brief.includes('Kể chuyện đi chơi cùng nhóm bạn'));
    assert.ok(detail.blockers.events.length > 0);

    // 6. Update config via PATCH
    const patchRes = await fetch(`${base}/api/projects/${testProjId}/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        style: 'travel-highlight',
        idea: 'Đổi sang recap du lịch nhịp nhanh!',
      }),
    });
    assert.equal(patchRes.status, 200);
    const detail2 = await fetch(`${base}/api/projects/${testProjId}`).then((r) => r.json());
    assert.equal(detail2.stylePreset.id, 'travel-highlight');
    assert.ok(detail2.brief.includes('recap du lịch nhịp nhanh'));

    // 7. Save cues directly via POST /api/projects/:id/cues
    const cuesRes = await fetch(`${base}/api/projects/${testProjId}/cues`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cues: [{ n: 1, text: 'Xin chào cả nhà!', prosody: 'upbeat', silent: false }],
      }),
    });
    assert.equal(cuesRes.status, 200);
    const detail3 = await fetch(`${base}/api/projects/${testProjId}`).then((r) => r.json());
    assert.equal(detail3.cues.length, 1);
    assert.equal(detail3.cues[0].text, 'Xin chào cả nhà!');

    // 8. Feedback blocker & resolve flow
    const fbRes = await fetch(`${base}/api/projects/${testProjId}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cue: 1, code: 'bad-crop', severity: 'blocker', message: 'Cắt mất mặt' }),
    }).then((r) => r.json());
    assert.equal(fbRes.ok, true);

    const detailWithBlocker = await fetch(`${base}/api/projects/${testProjId}`).then((r) => r.json());
    assert.equal(detailWithBlocker.openBlocking, 1);

    const resolveRes = await fetch(`${base}/api/projects/${testProjId}/feedback/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: fbRes.feedback.key, status: 'verified' }),
    }).then((r) => r.json());
    assert.equal(resolveRes.ok, true);

    const detailResolved = await fetch(`${base}/api/projects/${testProjId}`).then((r) => r.json());
    assert.equal(detailResolved.openBlocking, 0);

    // 9. Stop unknown job returns 404
    const stopRes = await fetch(`${base}/api/jobs/not-found/stop`, { method: 'POST' });
    assert.equal(stopRes.status, 404);

    // 10. Prosodies in /api/styles
    assert.ok(Array.isArray(stylesData.prosodies));
    assert.ok(stylesData.prosodies.some((p) => p.id === 'energetic'));
    assert.ok(stylesData.prosodies.some((p) => p.id === 'upbeat'));

    // 11. Media browse
    const browseRes = await fetch(`${base}/api/media/browse?dir=${encodeURIComponent(tmpSrc)}`).then((r) => r.json());
    assert.equal(browseRes.ok, true);
    assert.equal(browseRes.scan.total, 2);

    // 12. Cues validation warnings/errors + pronounce endpoint
    const badCues = await fetch(`${base}/api/projects/${testProjId}/cues`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cues: [{ n: 1, text: 'Có 12 bạn tham gia hôm nay.', prosody: 'energetic', silent: false }],
      }),
    }).then((r) => r.json());
    assert.equal(badCues.ok, true);
    assert.equal(badCues.validation.ok, false);
    assert.ok(badCues.validation.errors.some((e) => e.includes('chữ số')));

    const pronRes = await fetch(`${base}/api/projects/${testProjId}/pronounce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pronounce: { VinUni: 'vin u ni' } }),
    }).then((r) => r.json());
    assert.equal(pronRes.ok, true);
    assert.equal(pronRes.pronounce.VinUni, 'vin u ni');

    // 13. Approve prerequisite enforcement + Unapprove
    const approveEarly = await fetch(`${base}/api/projects/${testProjId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gate: 'events' }),
    });
    assert.equal(approveEarly.status, 400);

    const unapproveRes = await fetch(`${base}/api/projects/${testProjId}/unapprove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gate: 'events' }),
    }).then((r) => r.json());
    assert.equal(unapproveRes.ok, true);
    assert.equal(unapproveRes.state.approvals.events.approved, false);

    // 14. Feedback 'other' key collision guard
    const fbOther1 = await fetch(`${base}/api/projects/${testProjId}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cue: 1, code: 'other', severity: 'minor', message: 'Lỗi A' }),
    }).then((r) => r.json());
    const fbOther2 = await fetch(`${base}/api/projects/${testProjId}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cue: 1, code: 'other', severity: 'minor', message: 'Lỗi B' }),
    }).then((r) => r.json());
    assert.notEqual(fbOther1.feedback.key, fbOther2.feedback.key);
    const detailAfterOther = await fetch(`${base}/api/projects/${testProjId}`).then((r) => r.json());
    assert.ok(detailAfterOther.feedback.some((f) => f.message === 'Lỗi A'));
    assert.ok(detailAfterOther.feedback.some((f) => f.message === 'Lỗi B'));

    // 15. Media index update validation (in >= out rejected) & summary/tags saved
    const projDir = getProjectDir(testProjId);
    fs.writeFileSync(
      path.join(projDir, 'media-index.json'),
      JSON.stringify({
        media: [{ id: 'm1', type: 'video', path: 'clip1.mp4', duration: 10 }],
        events: [{
          id: 'e01',
          title: 'Sự kiện 1',
          summary: 'Cũ',
          tags: ['old'],
          segments: [{ id: 's1', media: 'm1', in: 0, out: 5 }],
        }],
      }),
      'utf8'
    );
    const badTrim = await fetch(`${base}/api/projects/${testProjId}/media-index/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: 'e01',
        segments: [{ id: 's1', in: 6, out: 4 }],
      }),
    });
    assert.equal(badTrim.status, 400);

    const goodIndexUpdate = await fetch(`${base}/api/projects/${testProjId}/media-index/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: 'e01',
        summary: 'Tóm tắt mới',
        tags: ['tag1', 'tag2'],
        segments: [{ id: 's1', in: 1, out: 5, excluded: true }],
      }),
    }).then((r) => r.json());
    assert.equal(goodIndexUpdate.ok, true);

    // 16. Challenge sync to brief.md, evaluation clamping, manualChecks, and status recompute
    const chRes = await fetch(`${base}/api/projects/${testProjId}/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawBrief: 'Mini Challenge: "Thử thách 2"\nDeadline: 23:59 - 20-12-2026\nHashtag: #TestTag',
        parsed: parseChallengeBrief('Mini Challenge: "Thử thách 2"\nDeadline: 23:59 - 20-12-2026\nHashtag: #TestTag'),
        submissions: [{ id: 'sub1', platform: 'facebook', url: 'https://fb.com/1', submittedToBtc: true }],
        evaluation: { views: -5, scores: { objective: 15, compliance: -2 } },
        manualChecks: { commentPosted: true },
        syncHashtags: true,
      }),
    }).then((r) => r.json());
    assert.equal(chRes.challenge.status, 'submitted');
    assert.equal(chRes.challenge.evaluation.views, 0);
    assert.equal(chRes.challenge.evaluation.scores.objective, 10);
    assert.equal(chRes.challenge.evaluation.scores.compliance, 0);
    const detailAfterCh = await fetch(`${base}/api/projects/${testProjId}`).then((r) => r.json());
    assert.ok(detailAfterCh.brief.includes('Thử thách 2'));

    // Removing submitted link reverts status from 'submitted'
    const chRes2 = await fetch(`${base}/api/projects/${testProjId}/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ submissions: [] }),
    }).then((r) => r.json());
    assert.notEqual(chRes2.challenge.status, 'submitted');

    // 17. Publish normalization
    const pubRes = await fetch(`${base}/api/projects/${testProjId}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        titles: ['  Tiêu đề 1  ', ''],
        thumbnailTexts: ['THUMB 1'],
        description: 'Mô tả test',
        hashtags: '#VinUni, vinuni, TestTag;',
      }),
    }).then((r) => r.json());
    assert.deepEqual(pubRes.publish.titles, ['Tiêu đề 1']);
    assert.deepEqual(pubRes.publish.hashtags, ['#VinUni', '#TestTag']);

    // 18. File Range 416 + download=1
    const range416 = await fetch(`${base}/api/projects/${testProjId}/file/cues.json`, {
      headers: { Range: 'bytes=999999-1000000' },
    });
    assert.equal(range416.status, 416);

    const dlRes = await fetch(`${base}/api/projects/${testProjId}/file/cues.json?download=1`);
    assert.equal(dlRes.status, 200);
    assert.ok((dlRes.headers.get('content-disposition') || '').includes('attachment'));

    // 19. Delete project removes only project directory, preserves source files
    const delRes = await fetch(`${base}/api/projects/${testProjId}`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(delRes.ok, true);
    assert.equal(fs.existsSync(getProjectDir(testProjId)), false);
    assert.equal(fs.existsSync(path.join(tmpSrc, 'clip1.mp4')), true);
  } finally {
    server.close();
    fs.rmSync(tmpSrc, { recursive: true, force: true });
    fs.rmSync(getProjectDir(testProjId), { recursive: true, force: true });
  }
});

test('Prosody unification, agent auto detection, challenge brief parsing, and 9:16 deliverables validation', () => {
  // Prosody unification
  assert.equal(CANONICAL_PROSODY, VOICE_PROSODY);
  const prosodies = listProsodyPresets();
  for (const id of ['natural', 'upbeat', 'warm', 'excited', 'reflective', 'energetic', 'punchline', 'deadpan', 'shocked', 'proud']) {
    assert.ok(prosodies.some((p) => p.id === id), `Missing prosody ${id}`);
    assert.ok(VOICE_PROSODY[id]?.speedMul > 0);
  }

  // Adapter provider order & 'auto' handling
  assert.deepEqual(
    listAgentProviders().map((p) => p.name),
    AGENT_PROVIDER_ORDER
  );
  const autoDetected = detectAgentProvider('auto');
  const defaultDetected = detectAgentProvider('');
  assert.deepEqual(autoDetected, defaultDetected);

  // Challenge parser handles hyphenated dates/formats, multiline objectives, bullets, multiple reminders
  const sampleBrief = `[Mini Challenge: "AI Thực Chiến 2026"]
Deadline: 23:59 - 16-12-2026 - Hình thức: Video 1-3 phút - Hashtag: #VinUni #AIThucChien
Bình luận: Đăng ký ngay tại link bên dưới!
Mục tiêu:
• Chia sẻ trải nghiệm học tập thực tế
• Lan tỏa tinh thần học AI cho sinh viên
Gợi ý cách truyền tải:
1. Mở đầu bằng một tình huống thật
2. Quay cận cảnh quá trình làm bài
Ngoài ra, nhớ tham gia họp Second Meeting!
Lưu ý: Nộp trước hạn 2 tiếng.`;
  const parsed = parseChallengeBrief(sampleBrief);
  assert.equal(parsed.title, 'AI Thực Chiến 2026');
  assert.equal(parsed.deadline, '23:59 - 16-12-2026');
  assert.equal(parsed.format, 'Video 1-3 phút');
  assert.deepEqual(parsed.requiredHashtags, ['#VinUni', '#AIThucChien']);
  assert.equal(parsed.mandatoryComment, 'Đăng ký ngay tại link bên dưới!');
  assert.equal(parsed.objectives.length, 2);
  assert.equal(parsed.angles.length, 2);
  assert.equal(parsed.sideReminders.length, 2);

  // Compliance does not auto-pass comment-cta without manual check
  const compUnchecked = evaluateChallengeCompliance({
    challenge: { parsed, manualChecks: { commentPosted: false }, submissions: [] },
    hasRender: true,
    publish: { hashtags: ['#VinUni', '#AIThucChien'] },
  });
  assert.equal(compUnchecked.find((c) => c.id === 'comment-cta').ok, false);

  assert.deepEqual(normalizeHashtags('#One, two; #one!'), ['#One', '#two']);

  // 9:16-only deliverables validation
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'vlog-deliv-9x16-'));
  try {
    fs.mkdirSync(path.join(tmpProj, 'render'), { recursive: true });
    fs.mkdirSync(path.join(tmpProj, 'deliver'), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, 'state.json'), JSON.stringify({ config: { aspect: '9:16' } }));
    fs.writeFileSync(path.join(tmpProj, 'render', 'demo-9x16.mp4'), 'mp4');
    fs.writeFileSync(path.join(tmpProj, 'render', 'demo.srt'), '1\n00:00:00,000 --> 00:00:01,000\nHi\n');
    fs.writeFileSync(path.join(tmpProj, 'deliver', 'transcript.txt'), 'Hi');
    fs.writeFileSync(path.join(tmpProj, 'deliver', 'chapters.txt'), '00:00: Mở đầu\n');
    fs.writeFileSync(path.join(tmpProj, 'deliver', 'DESCRIPTION.md'), 'Giọng đọc được tạo bằng AI');
    fs.writeFileSync(path.join(tmpProj, 'PROMPTS.md'), '# Log');
    const res = validateDeliverables(tmpProj, 'demo');
    assert.equal(res.ok, true, res.errors.join('; '));
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }
});

test('System config PATCH persists and restores studio-config.json safely', async () => {
  const cfgPath = path.join(VLOG_DIR, 'studio-config.json');
  const hadCfg = fs.existsSync(cfgPath);
  const prevCfg = hadCfg ? fs.readFileSync(cfgPath, 'utf8') : null;
  const server = createUiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const patch = await fetch(`${base}/api/system/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferredProvider: 'codex', autoAgent: false }),
    }).then((r) => r.json());
    assert.equal(patch.ok, true);
    assert.equal(patch.config.preferredProvider, 'codex');
    assert.equal(patch.config.autoAgent, false);

    const status = await fetch(`${base}/api/system/status`).then((r) => r.json());
    assert.equal(status.preferredProvider, 'codex');
    assert.equal(status.config.autoAgent, false);
    assert.ok(Array.isArray(status.checks));
  } finally {
    server.close();
    if (hadCfg) {
      fs.writeFileSync(cfgPath, prevCfg, 'utf8');
    } else if (fs.existsSync(cfgPath)) {
      fs.rmSync(cfgPath, { force: true });
    }
  }
});
