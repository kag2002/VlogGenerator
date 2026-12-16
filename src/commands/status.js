import {
  STAGES,
  appendFeedback,
  appendRun,
  getLatestFeedbackByKey,
  getOpenBlockingFeedback,
  readProjectState,
  readRuns,
  writeProjectState,
} from '../utils/state.js';

export function runStatus(id) {
  const state = readProjectState(id);
  const blocking = getOpenBlockingFeedback(id);
  const allFb = getLatestFeedbackByKey(id);

  console.log(`=== Trạng thái project: ${id} ===`);
  console.log(`Nguồn: ${state.config.sourceRoot}`);
  console.log(`Mục tiêu: ${state.config.target} | Tỉ lệ: ${state.config.aspect} | Giọng: ${state.config.voice || '(chưa chọn)'}`);
  console.log(`Các stage đã xong: ${state.completedStages.length ? state.completedStages.join(', ') : '(chưa chạy)'}`);
  console.log('Điểm duyệt:');
  console.log(`  1. events (danh sách sự kiện): ${state.approvals.events.approved ? `ĐÃ DUYỆT (${state.approvals.events.at})` : 'CHỜ DUYỆT'}`);
  console.log(`  2. script (lời + shot plan):   ${state.approvals.script.approved ? `ĐÃ DUYỆT (${state.approvals.script.at})` : 'CHỜ DUYỆT'}`);
  console.log(`  3. edit (bản dựng + QA):       ${state.approvals.edit.approved ? `ĐÃ DUYỆT (${state.approvals.edit.at})` : 'CHỜ DUYỆT'}`);
  console.log(`Feedback mở: ${allFb.filter((f) => ['open', 'planned', 'applied'].includes(f.status)).length} (blocker/major: ${blocking.length})`);
  if (blocking.length) {
    for (const f of blocking) {
      console.log(`  - [${f.severity}] cue=${f.cue ?? 'global'} code=${f.code} (lần ${f.recurrence}): ${f.message}`);
    }
  }
  const nextStage = STAGES.find((s) => !state.completedStages.includes(s));
  console.log(`Stage tiếp theo: ${nextStage || 'ĐÃ HOÀN TẤT TOÀN BỘ'}`);
  return { state, blocking, nextStage };
}

export function runApprove(id, gate) {
  if (!['events', 'script', 'edit'].includes(gate)) {
    throw new Error(`Gate duyệt không hợp lệ "${gate}". Chọn một trong: events | script | edit.`);
  }
  const state = readProjectState(id);
  if (gate === 'edit') {
    const blocking = getOpenBlockingFeedback(id);
    if (blocking.length > 0) {
      throw new Error(
        `Không thể duyệt "edit" vì còn ${blocking.length} finding blocker/major chưa đóng. Xử lý hết rồi chạy verify + QA lại.`
      );
    }
  }
  state.approvals[gate] = { approved: true, at: new Date().toISOString() };
  writeProjectState(id, state);
  appendRun(id, {
    stage: `approve:${gate}`,
    actor: 'user',
    status: 'ok',
    notes: `Người dùng duyệt gate ${gate}`,
  });
  console.log(`Đã duyệt gate "${gate}" cho project "${id}".`);
  return state;
}

export function runFeedback(id, { cue = null, code = 'other', severity = 'major', message, status = 'open', source = 'user' }) {
  if (!message || !message.trim()) {
    throw new Error('Cần nhập nội dung feedback.');
  }
  if (!['blocker', 'major', 'minor'].includes(severity)) {
    throw new Error('Severity phải là blocker, major hoặc minor.');
  }
  const rec = appendFeedback(id, {
    cue: cue !== null && cue !== undefined ? Number(cue) : null,
    code,
    severity,
    message: message.trim(),
    status,
    source,
  });
  console.log(`Đã ghi feedback ${rec.id} [${rec.severity}] cue=${rec.cue ?? 'global'} code=${rec.code} (recurrence=${rec.recurrence}).`);
  return rec;
}

export function runReport(id) {
  const state = readProjectState(id);
  const runs = readRuns(id);
  const fb = getLatestFeedbackByKey(id);

  console.log(`=== Báo cáo project: ${id} ===`);
  console.log(`Tổng số lượt chạy (runs.jsonl): ${runs.length}`);
  const byStage = {};
  for (const r of runs) {
    byStage[r.stage] = (byStage[r.stage] || 0) + 1;
  }
  for (const [stage, count] of Object.entries(byStage)) {
    console.log(`  - ${stage}: ${count} lượt`);
  }
  const totalTokens = runs.reduce((acc, r) => acc + (r.tokens?.total || 0), 0);
  if (totalTokens > 0) {
    console.log(`Tổng token agent đã ghi nhận: ${totalTokens}`);
  }
  console.log(`Tổng feedback theo key (feedback.jsonl): ${fb.length}`);
  for (const item of fb) {
    console.log(`  - ${item.id} [${item.status}/${item.severity}] cue=${item.cue ?? '-'} ${item.code} (x${item.recurrence}): ${item.message}`);
  }
  return { state, runs, feedback: fb };
}
