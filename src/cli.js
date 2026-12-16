#!/usr/bin/env node
import { runDoctor } from './commands/doctor.js';
import { runSetup } from './commands/setup.js';
import { runNew } from './commands/new.js';
import { runApprove, runFeedback, runReport, runStatus } from './commands/status.js';
import { runIngest } from './stages/ingest.js';
import { STAGES, readProjectState } from './utils/state.js';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function printHelp() {
  console.log(`Vlog Studio CLI
Cách dùng:
  npm run vlog -- doctor [--json]
  npm run vlog -- setup [--model small] [--skip-model]
  npm run vlog -- new <id> [--source .] [--voice "Tên giọng"] [--target 6.5m] [--aspect 16:9]
  npm run vlog -- run <id> [--stage ingest|index|script|voice|edit|render|deliver] [--until <stage>]
  npm run vlog -- status <id>
  npm run vlog -- approve <id> <events|script|edit>
  npm run vlog -- feedback <id> --cue <n> [--code <code_name>] [--severity blocker|major|minor] "<nội dung>"
  npm run vlog -- report <id>
  npm run vlog -- verify <id>
  npm run vlog -- ui [--port 4173]
`);
}

async function runStageByName(id, stage, flags) {
  if (stage === 'ingest') {
    return await runIngest(id, { skipProxies: Boolean(flags['skip-proxies']) });
  }
  if (stage === 'index') {
    const { runIndexStage } = await import('./stages/index-media.js');
    return await runIndexStage(id, flags);
  }
  if (stage === 'script') {
    const { runScriptStage } = await import('./stages/script.js');
    return await runScriptStage(id, flags);
  }
  if (stage === 'voice') {
    const { runVoiceStage } = await import('./stages/voice.js');
    return await runVoiceStage(id, flags);
  }
  if (stage === 'edit') {
    const { runEditStage } = await import('./stages/edit.js');
    return await runEditStage(id, flags);
  }
  if (stage === 'render') {
    const { runRenderStage } = await import('./stages/render.js');
    return await runRenderStage(id, flags);
  }
  if (stage === 'deliver') {
    const { runDeliverStage } = await import('./stages/deliver.js');
    return await runDeliverStage(id, flags);
  }
  throw new Error(`Stage chưa được hỗ trợ: ${stage}`);
}

async function handleRun(id, flags) {
  if (!id) throw new Error('Thiếu <id> project.');
  if (flags.stage) {
    if (!STAGES.includes(flags.stage)) {
      throw new Error(`Stage không hợp lệ "${flags.stage}". Hợp lệ: ${STAGES.join(', ')}`);
    }
    return await runStageByName(id, flags.stage, flags);
  }

  const untilIdx = flags.until ? STAGES.indexOf(flags.until) : STAGES.length - 1;
  if (untilIdx === -1) {
    throw new Error(`--until không hợp lệ "${flags.until}". Hợp lệ: ${STAGES.join(', ')}`);
  }

  for (let i = 0; i <= untilIdx; i++) {
    const stage = STAGES[i];
    const state = readProjectState(id);

    // Check approval gates before entering gated stages
    if (stage === 'script' && !state.approvals.events.approved) {
      console.log(`[STOP] Đã xong stage "index". Cần người dùng duyệt danh sách sự kiện trước khi sang "script".`);
      console.log(`       Kiểm tra projects/${id}/media-index.json rồi chạy: npm run vlog -- approve ${id} events`);
      return { stoppedAt: 'events' };
    }
    if (stage === 'voice' && !state.approvals.script.approved) {
      console.log(`[STOP] Đã xong stage "script". Cần người dùng duyệt lời + shot plan trước khi sinh giọng.`);
      console.log(`       Kiểm tra projects/${id}/script.md và qa/plan/ rồi chạy: npm run vlog -- approve ${id} script`);
      return { stoppedAt: 'script' };
    }
    if (stage === 'render' && !state.approvals.edit.approved) {
      console.log(`[STOP] Đã xong stage "edit". Cần xử lý hết finding blocker/major và duyệt bản dựng trước khi render.`);
      console.log(`       Mở projects/${id}/qa/auto/index.html rồi chạy: npm run vlog -- approve ${id} edit`);
      return { stoppedAt: 'edit' };
    }

    if (state.completedStages.includes(stage) && !flags.force) {
      console.log(`[skip] Stage "${stage}" đã hoàn tất (dùng --force để chạy lại).`);
      continue;
    }

    await runStageByName(id, stage, flags);
  }
  return { ok: true };
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  switch (cmd) {
    case 'doctor': {
      const res = await runDoctor({ json: Boolean(flags.json) });
      if (!res.ok) process.exitCode = 1;
      break;
    }
    case 'setup':
      await runSetup({ model: flags.model || 'small', skipModelDownload: Boolean(flags['skip-model']) });
      break;
    case 'new':
      await runNew(positionals[1], flags);
      break;
    case 'run':
      await handleRun(positionals[1], flags);
      break;
    case 'status':
      runStatus(positionals[1]);
      break;
    case 'approve':
      runApprove(positionals[1], positionals[2]);
      break;
    case 'feedback':
      runFeedback(positionals[1], {
        cue: flags.cue ?? null,
        code: flags.code || 'other',
        severity: flags.severity || 'major',
        status: flags.status || 'open',
        message: positionals.slice(2).join(' '),
      });
      break;
    case 'report':
      runReport(positionals[1]);
      break;
    case 'verify': {
      const { runVerify } = await import('./stages/verify.js');
      const res = await runVerify(positionals[1], flags);
      if (!res.ok) process.exitCode = 1;
      break;
    }
    case 'voice': {
      const { runVoiceStage } = await import('./stages/voice.js');
      await runVoiceStage(positionals[1], flags);
      break;
    }
    case 'render': {
      const { runRenderStage } = await import('./stages/render.js');
      await runRenderStage(positionals[1], flags);
      break;
    }
    case 'ui': {
      const { runUiServer } = await import('./ui/server.js');
      await runUiServer({ port: flags.port || 4173 });
      break;
    }
    default:
      console.error(`Lệnh không hợp lệ: ${cmd}`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[ERROR] ${err.message}`);
  process.exitCode = 1;
});
