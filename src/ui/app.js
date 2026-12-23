// Vlog Studio Frontend Controller

const STAGE_LABELS = {
  ingest: '1. Nhập media',
  index: '2. Phân loại',
  script: '3. Kịch bản',
  voice: '4. Giọng đọc',
  edit: '5. Dựng & QA',
  render: '6. Xuất MP4',
  deliver: '7. Đóng gói',
};

const ALL_PROSODY_FALLBACK = [
  { id: 'natural', label: 'Tự nhiên (natural)' },
  { id: 'energetic', label: 'Năng lượng (energetic)' },
  { id: 'upbeat', label: 'Vui tươi (upbeat)' },
  { id: 'warm', label: 'Ấm áp (warm)' },
  { id: 'excited', label: 'Hào hứng (excited)' },
  { id: 'reflective', label: 'Trầm lắng (reflective)' },
  { id: 'proud', label: 'Tự hào (proud)' },
  { id: 'punchline', label: 'Nhấn hài (punchline)' },
  { id: 'deadpan', label: 'Tỉnh bơ (deadpan)' },
  { id: 'shocked', label: 'Bất ngờ (shocked)' },
];

const QA_CODE_OPTIONS = [
  { value: 'other', label: 'Lỗi khác (other)' },
  { value: 'off-story', label: 'Lệch mạch chuyện (off-story)' },
  { value: 'bad-crop', label: 'Cắt khung xấu (bad-crop)' },
  { value: 'overlap', label: 'Đè chữ / chồng frame (overlap)' },
  { value: 'text-overflow', label: 'Tràn chữ (text-overflow)' },
  { value: 'unreadable', label: 'Khó đọc chữ (unreadable)' },
  { value: 'covers-face', label: 'Che mặt (covers-face)' },
  { value: 'black-bars', label: 'Viền đen (black-bars)' },
  { value: 'jump-cut', label: 'Cắt giật (jump-cut)' },
  { value: 'shaky', label: 'Rung lắc (shaky)' },
  { value: 'exposure', label: 'Cháy sáng / tối (exposure)' },
  { value: 'repetitive', label: 'Cảnh lặp lại (repetitive)' },
];

const QA_SEVERITY_OPTIONS = [
  { value: 'major', label: 'Quan trọng (major)' },
  { value: 'blocker', label: 'Chặn duyệt (blocker)' },
  { value: 'minor', label: 'Nhẹ (minor)' },
];

// App state
let currentView = 'project'; // 'project' | 'dashboard' | 'system'
let currentId = null;
let currentTab = 'overview';
let currentDetail = null;
let workspaceMountedForId = null;

let projectsCache = [];
let sidebarSearchQuery = '';
let stylePresets = [];
let prosodyOptions = [...ALL_PROSODY_FALLBACK];
let citVoicesList = [];
let citOnline = false;
let citHealthInfo = null;

let previewMode = 'video'; // 'video' | 'thumb' | 'media'
let previewAspect = '16:9';
let selectedThumbIdx = 0;
let selectedThumbBgIdx = 0;
let selectedEventId = null;
let selectedPreviewMedia = null;
let assetCacheVersion = Date.now();

let autoApprovePref = localStorage.getItem('vlog-studio-auto-approve') === '1';
let useBgmPref = localStorage.getItem('vlog-studio-use-bgm') !== '0';
let jobLogExpanded = false;

let activeJobId = null;
let jobPollTimer = null;
let jobElapsedTimer = null;
let lastJobState = null;

let setupPollTimer = null;
let setupJobState = null;
let viewLoadSeq = 0;

// View-local filter & UI states
let dashFilter = 'all';
let dashSearch = '';
let dashSortKey = 'deadline';
let dashSortDir = 'asc';

let segFilter = 'all';
let segSearch = '';
let cueFilter = 'all';
let cueSearch = '';
let fbFilter = 'all';
let qaOnlyErrors = false;
let showAllRuns = false;
let showBriefCard = false;
let showScriptMdCard = false;
let showPronounceCard = false;
let showIngestSheets = false;

// Dirty form tracking
const dirtyForms = new Set();

// Lightbox state
let lightboxItems = [];
let lightboxIdx = 0;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getTheme() {
  return document.documentElement.getAttribute('data-theme') || 'light';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('vlog-studio-theme', theme);
  const label = theme === 'dark' ? 'Chế độ sáng' : 'Chế độ tối';
  const btn = document.getElementById('btnToggleTheme');
  if (btn) btn.textContent = label;
  const btnMob = document.getElementById('btnToggleThemeMobile');
  if (btnMob) btnMob.textContent = theme === 'dark' ? 'Sáng' : 'Tối';
}

(function initTheme() {
  const saved = localStorage.getItem('vlog-studio-theme');
  applyTheme(saved === 'dark' || saved === 'light' ? saved : 'light');
})();

function toggleTheme() {
  applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
}

// Toast notifications
function showToast(message, type = 'info', duration = 3800) {
  const stack = document.getElementById('toastContainer');
  if (!stack) return;
  while (stack.children.length >= 4) {
    stack.firstElementChild?.remove();
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'err' ? 'alert' : 'status');
  el.innerHTML = `<span>${esc(message)}</span><button type="button" class="toast-close" aria-label="Đóng thông báo">x</button>`;
  el.querySelector('.toast-close')?.addEventListener('click', () => el.remove());
  stack.appendChild(el);
  if (duration > 0) {
    setTimeout(() => {
      if (el.isConnected) el.remove();
    }, duration);
  }
}

// Safe fetch wrapper (handles non-JSON errors gracefully)
async function api(path, opts) {
  const res = await fetch(path, opts);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  let data = null;
  if (ct.includes('application/json')) {
    data = await res.json();
  } else {
    const text = await res.text();
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text || `HTTP ${res.status}` };
    }
  }
  if (!res.ok) {
    throw new Error(data?.error || data?.message || `Lỗi API (${res.status})`);
  }
  return data;
}

function fileUrl(rel, version = null) {
  if (!currentId || !rel) return '';
  const base = `/api/projects/${encodeURIComponent(currentId)}/file/${rel}`;
  return version ? `${base}?v=${encodeURIComponent(version)}` : base;
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatElapsed(isoStart) {
  if (!isoStart) return '00:00';
  const diff = Math.max(0, Math.floor((Date.now() - new Date(isoStart).getTime()) / 1000));
  const m = String(Math.floor(diff / 60)).padStart(2, '0');
  const s = String(diff % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function formatDateTime(iso) {
  if (!iso) return '-';
  return String(iso).slice(0, 19).replace('T', ' ');
}

function normalizeHashtags(raw) {
  const parts = String(raw || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim().replace(/^[#.,;!?]+|[.,;!?]+$/g, ''))
    .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const tag = '#' + p;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

function parseDeadlineDate(dl) {
  if (!dl) return null;
  const dm = String(dl).match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dm) {
    const d = Number(dm[1]);
    const m = Number(dm[2]) - 1;
    const y = Number(dm[3]);
    const dt = new Date(y, m, d, 23, 59, 59);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const ym = String(dl).match(/(\d{4})-(\d{2})-(\d{2})/);
  if (ym) {
    const dt = new Date(Number(ym[1]), Number(ym[2]) - 1, Number(ym[3]), 23, 59, 59);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  return null;
}

function getDeadlineUrgency(dl) {
  const dt = parseDeadlineDate(dl);
  if (!dt) return null;
  const hours = (dt.getTime() - Date.now()) / 3600000;
  if (hours < 0) return { cls: 'err', text: 'Quá hạn' };
  if (hours <= 48) return { cls: 'warn', text: 'Sắp hết hạn' };
  return null;
}

// In-app Confirm Modal (replaces window.confirm / window.alert)
function confirmModal({
  title = 'Xác nhận thao tác',
  sub = '',
  message = '',
  okLabel = 'Xác nhận',
  okClass = 'primary',
  cancelLabel = 'Hủy',
  secondaryLabel = '',
  requireMatchText = '',
} = {}) {
  return new Promise((resolve) => {
    const dlg = document.getElementById('confirmDialog');
    const titleEl = document.getElementById('confirmTitle');
    const subEl = document.getElementById('confirmSub');
    const msgEl = document.getElementById('confirmMessage');
    const typeWrap = document.getElementById('confirmTypeWrap');
    const typeLabel = document.getElementById('confirmTypeLabel');
    const typeInput = document.getElementById('confirmTypeInput');
    const errEl = document.getElementById('confirmError');
    const okBtn = document.getElementById('btnConfirmOk');
    const cancelBtn = document.getElementById('btnConfirmCancel');
    const closeBtn = document.getElementById('btnConfirmClose');
    const secBtn = document.getElementById('btnConfirmSecondary');
    const form = document.getElementById('confirmForm');

    titleEl.textContent = title;
    subEl.textContent = sub;
    subEl.style.display = sub ? 'block' : 'none';
    msgEl.textContent = message;
    errEl.textContent = '';

    okBtn.textContent = okLabel;
    okBtn.className = `btn ${okClass}`;
    cancelBtn.textContent = cancelLabel;

    if (secondaryLabel) {
      secBtn.textContent = secondaryLabel;
      secBtn.style.display = 'inline-flex';
    } else {
      secBtn.style.display = 'none';
    }

    if (requireMatchText) {
      typeWrap.style.display = 'flex';
      typeLabel.textContent = `Nhập "${requireMatchText}" để xác nhận:`;
      typeInput.value = '';
      typeInput.placeholder = requireMatchText;
    } else {
      typeWrap.style.display = 'none';
      typeInput.value = '';
    }

    let settled = false;
    const cleanup = (result) => {
      if (settled) return;
      settled = true;
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
      closeBtn.removeEventListener('click', onCancel);
      secBtn.removeEventListener('click', onSecondary);
      dlg.removeEventListener('cancel', onCancel);
      if (dlg.open) dlg.close();
      resolve(result);
    };

    const onSubmit = (ev) => {
      ev.preventDefault();
      if (requireMatchText && typeInput.value.trim() !== requireMatchText) {
        errEl.textContent = `Vui lòng nhập đúng "${requireMatchText}".`;
        typeInput.focus();
        return;
      }
      cleanup('ok');
    };
    const onCancel = () => cleanup('cancel');
    const onSecondary = () => cleanup('secondary');

    form.addEventListener('submit', onSubmit);
    cancelBtn.addEventListener('click', onCancel);
    closeBtn.addEventListener('click', onCancel);
    secBtn.addEventListener('click', onSecondary);
    dlg.addEventListener('cancel', onCancel);

    dlg.showModal();
    if (requireMatchText) typeInput.focus();
    else okBtn.focus();
  });
}

// Dirty state helpers
function markDirty(key) {
  if (!dirtyForms.has(key)) {
    dirtyForms.add(key);
    updateDirtyIndicators();
  }
}

function clearDirty(key) {
  if (key) dirtyForms.delete(key);
  else dirtyForms.clear();
  updateDirtyIndicators();
}

function updateDirtyIndicators() {
  document.querySelectorAll('[data-dirty-badge]').forEach((el) => {
    const key = el.dataset.dirtyBadge;
    el.style.display = dirtyForms.has(key) ? 'inline-block' : 'none';
  });
  document.querySelectorAll('[data-sticky-bar]').forEach((el) => {
    const key = el.dataset.stickyBar;
    el.style.display = dirtyForms.has(key) ? 'flex' : 'none';
  });
}

async function guardUnsaved(keysToCheck = null) {
  const active = keysToCheck
    ? [...dirtyForms].filter((k) => keysToCheck.includes(k))
    : [...dirtyForms];
  if (!active.length) return true;
  const choice = await confirmModal({
    title: 'Bạn có thay đổi chưa lưu',
    sub: 'Dữ liệu đang chỉnh sửa chưa được lưu vào dự án.',
    message: 'Nếu rời đi bây giờ, các chỉnh sửa chưa lưu sẽ bị bỏ qua. Bạn có muốn bỏ thay đổi?',
    okLabel: 'Bỏ thay đổi',
    okClass: 'danger',
    cancelLabel: 'Ở lại lưu',
  });
  if (choice === 'ok') {
    for (const k of active) dirtyForms.delete(k);
    updateDirtyIndicators();
    return true;
  }
  return false;
}

window.addEventListener('beforeunload', (e) => {
  if (dirtyForms.size > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// Shared Image Lightbox
function openLightbox(items, startIdx = 0) {
  if (!items || !items.length) return;
  lightboxItems = items;
  lightboxIdx = Math.max(0, Math.min(startIdx, items.length - 1));
  renderLightboxFrame();
  const dlg = document.getElementById('lightboxDialog');
  if (!dlg.open) dlg.showModal();
}

function renderLightboxFrame() {
  const item = lightboxItems[lightboxIdx];
  if (!item) return;
  const img = document.getElementById('lightboxImg');
  const cap = document.getElementById('lightboxCaption');
  const rawLink = document.getElementById('lightboxOpenRaw');
  const prevBtn = document.getElementById('btnLightboxPrev');
  const nextBtn = document.getElementById('btnLightboxNext');
  img.src = item.src;
  cap.textContent = `${lightboxIdx + 1}/${lightboxItems.length} - ${item.caption || ''}`;
  rawLink.href = item.src;
  prevBtn.disabled = lightboxIdx <= 0;
  nextBtn.disabled = lightboxIdx >= lightboxItems.length - 1;
}

function initLightboxControls() {
  const dlg = document.getElementById('lightboxDialog');
  document.getElementById('btnLightboxClose')?.addEventListener('click', () => dlg.close());
  document.getElementById('btnLightboxPrev')?.addEventListener('click', () => {
    if (lightboxIdx > 0) {
      lightboxIdx--;
      renderLightboxFrame();
    }
  });
  document.getElementById('btnLightboxNext')?.addEventListener('click', () => {
    if (lightboxIdx < lightboxItems.length - 1) {
      lightboxIdx++;
      renderLightboxFrame();
    }
  });
  dlg?.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  dlg?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' && lightboxIdx > 0) {
      lightboxIdx--;
      renderLightboxFrame();
    } else if (e.key === 'ArrowRight' && lightboxIdx < lightboxItems.length - 1) {
      lightboxIdx++;
      renderLightboxFrame();
    }
  });
}

// URL hash routing
function syncUrlHash() {
  let target = '#dashboard';
  if (currentView === 'system') target = '#system';
  else if (currentView === 'project' && currentId) {
    target = `#project/${encodeURIComponent(currentId)}/${encodeURIComponent(currentTab)}`;
  }
  if (window.location.hash !== target) {
    history.replaceState(null, '', target);
  }
}

function parseUrlHash() {
  const h = (window.location.hash || '').replace(/^#/, '');
  if (!h) return null;
  if (h === 'dashboard') return { view: 'dashboard' };
  if (h === 'system') return { view: 'system' };
  const m = h.match(/^project\/([^/]+)(?:\/([^/]+))?$/);
  if (m) {
    return {
      view: 'project',
      id: decodeURIComponent(m[1]),
      tab: decodeURIComponent(m[2] || 'overview'),
    };
  }
  return null;
}

// Mobile Sidebar Drawer
function setSidebarOpen(open) {
  const aside = document.getElementById('appSidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  aside?.classList.toggle('open', open);
  backdrop?.classList.toggle('open', open);
}

// Style Picker rendering
function renderStyleCards(containerId, selectedId, onSelect) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = stylePresets
    .map((s) => {
      const p = s.preview || {};
      const sel = s.id === selectedId ? 'selected' : '';
      return `
        <button type="button" class="vs-style-card ${sel}" data-style-id="${esc(s.id)}">
          <div class="vs-style-specimen" style="background:${esc(p.bg || '#16253b')};border:1px solid ${esc(p.surface || '#223')};">
            <div class="vs-style-chapter" style="color:${esc(p.secondary || '#bae6fd')};">${esc(p.chapterSample || s.name)}</div>
            <div class="vs-style-caption"><span style="color:${esc(p.accent || '#fef08a')};">*</span> ${esc(p.captionSample || '')}</div>
          </div>
          <div class="vs-style-head">
            <span class="vs-style-name">${esc(s.name)}</span>
            <span class="badge info">${esc(s.badge || s.id)}</span>
          </div>
          <div class="vs-style-desc">${esc(s.tagline)}</div>
        </button>`;
    })
    .join('');

  el.querySelectorAll('.vs-style-card').forEach((btn) => {
    btn.addEventListener('click', () => onSelect(btn.dataset.styleId));
  });
}

async function loadStyles() {
  try {
    const data = await api('/api/styles');
    stylePresets = data.styles || [];
    if (Array.isArray(data.prosodies) && data.prosodies.length) {
      prosodyOptions = data.prosodies.map((p) =>
        typeof p === 'string'
          ? ALL_PROSODY_FALLBACK.find((x) => x.id === p) || { id: p, label: p }
          : { id: p.id, label: p.label || p.id }
      );
    }
    const defaultStyle = data.defaultStyle || 'vlog-vui-ve';
    bindNewStylePicker(defaultStyle);
  } catch (e) {
    showToast(`Không tải được danh sách phong cách: ${e.message}`, 'err');
  }
}

function bindNewStylePicker(selectedId) {
  const hidden = document.getElementById('newStyleInput');
  if (hidden) hidden.value = selectedId;
  renderStyleCards('newStylePicker', selectedId, (nextId) => bindNewStylePicker(nextId));
}

async function loadCit({ toastOnResult = false } = {}) {
  const box = document.getElementById('citBox');
  const voiceSelect = document.getElementById('newVoiceSelect');
  const voiceHint = document.getElementById('newVoiceHint');
  const datalist = document.getElementById('citVoicesDatalist');
  try {
    const d = await api('/api/cit/health');
    citOnline = Boolean(d.ok);
    citHealthInfo = d.health || null;
    citVoicesList = d.voices || [];
    if (box) {
      if (citOnline) {
        box.innerHTML = `
          <div><span class="dot ok"></span><strong>CIT Online</strong><br>${esc(d.health?.engine || 'CIT')} · ${citVoicesList.length} giọng</div>
          <div class="cit-actions">
            <button type="button" class="btn sm" id="btnRecheckCit">Kiểm tra lại</button>
          </div>`;
      } else {
        box.innerHTML = `
          <div><span class="dot warn"></span><strong>CIT Offline</strong><br>Mở CIT Voice Studio trước khi sinh giọng</div>
          <div class="cit-actions">
            <button type="button" class="btn sm" id="btnRecheckCit">Kiểm tra lại</button>
            <button type="button" class="btn sm" id="btnCitToSystem">Thiết lập</button>
          </div>`;
      }
      box.querySelector('#btnRecheckCit')?.addEventListener('click', () => loadCit({ toastOnResult: true }));
      box.querySelector('#btnCitToSystem')?.addEventListener('click', () => openSystemView());
    }
    if (voiceSelect) {
      const prev = voiceSelect.value;
      voiceSelect.innerHTML =
        '<option value="">Tự chọn / cấu hình sau</option>' +
        citVoicesList.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
      if (prev && citVoicesList.includes(prev)) voiceSelect.value = prev;
    }
    if (voiceHint) {
      voiceHint.textContent = citOnline ? `${citVoicesList.length} giọng sẵn sàng` : 'CIT đang offline - có thể chọn giọng sau';
    }
    if (datalist) {
      datalist.innerHTML = citVoicesList.map((v) => `<option value="${esc(v)}"></option>`).join('');
    }
    if (toastOnResult) {
      showToast(citOnline ? `CIT Voice đang hoạt động (${citVoicesList.length} giọng).` : 'CIT Voice vẫn đang offline.', citOnline ? 'ok' : 'warn');
    }
  } catch {
    citOnline = false;
    citVoicesList = [];
    if (box) {
      box.innerHTML = `
        <div><span class="dot warn"></span><strong>CIT Offline</strong></div>
        <div class="cit-actions">
          <button type="button" class="btn sm" id="btnRecheckCit">Kiểm tra lại</button>
          <button type="button" class="btn sm" id="btnCitToSystem">Thiết lập</button>
        </div>`;
      box.querySelector('#btnRecheckCit')?.addEventListener('click', () => loadCit({ toastOnResult: true }));
      box.querySelector('#btnCitToSystem')?.addEventListener('click', () => openSystemView());
    }
    if (voiceHint) voiceHint.textContent = 'CIT đang offline - có thể chọn giọng sau';
  }
}

function updateSidebarNavActive() {
  document.getElementById('btnNavDashboard')?.classList.toggle('active', currentView === 'dashboard');
  document.getElementById('btnNavSystem')?.classList.toggle('active', currentView === 'system');
}

function renderSidebarProjects(projects = projectsCache) {
  const list = document.getElementById('projList');
  const countLabel = document.getElementById('projCountLabel');
  if (countLabel) countLabel.textContent = `Dự án (${projects.length})`;
  if (!list) return;

  const q = sidebarSearchQuery.trim().toLowerCase();
  const filtered = q
    ? projects.filter((p) => (p.title || '').toLowerCase().includes(q) || p.id.toLowerCase().includes(q))
    : projects;

  list.innerHTML =
    filtered
      .map((p) => {
        const isRunning = Boolean(p.isRunning || (activeJobId && lastJobState?.projectId === p.id && lastJobState?.status === 'running'));
        const activeCls = currentView === 'project' && p.id === currentId ? 'active' : '';
        return `
          <div class="proj-item-wrap">
            <button type="button" class="proj-item ${activeCls}" data-proj="${esc(p.id)}">
              <div class="proj-item-top">
                <div class="name">${isRunning ? '<span class="pulse-dot" style="display:inline-block;margin-right:5px;"></span>' : ''}${esc(p.title)}</div>
                ${p.openBlocking > 0 ? `<span class="badge err" title="${p.openBlocking} lỗi QA chặn duyệt">${p.openBlocking}</span>` : ''}
              </div>
              <div class="meta">
                <span>${esc(p.style)} · ${p.completedStages.length}/7</span>
                ${p.hasRender ? '<span class="badge ok" style="padding:0 5px;font-size:10px;">MP4</span>' : ''}
              </div>
              ${p.challengeDeadline ? `<div class="meta" style="color:var(--vu-brand-primary);">Hạn: ${esc(p.challengeDeadline)}${p.submissionsCount ? ` · ${p.submissionsCount} link` : ''}</div>` : ''}
            </button>
            <button type="button" class="btn sm proj-del-btn" data-del-proj="${esc(p.id)}" title="Xóa dự án ${esc(p.id)}" aria-label="Xóa dự án ${esc(p.title)}">x</button>
          </div>`;
      })
      .join('') || `<div class="empty-msg">${q ? 'Không tìm thấy dự án phù hợp.' : 'Chưa có dự án nào. Bấm "+ Dự án / Challenge mới" để bắt đầu.'}</div>`;

  list.querySelectorAll('.proj-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      setSidebarOpen(false);
      selectProject(btn.dataset.proj);
    });
  });
  list.querySelectorAll('[data-del-proj]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteProjectPrompt(btn.dataset.delProj);
    });
  });
}

async function loadProjectsSidebarOnly() {
  try {
    const { projects } = await api('/api/projects');
    projectsCache = projects || [];
    renderSidebarProjects(projectsCache);
  } catch (e) {
    showToast(`Không tải được danh sách dự án: ${e.message}`, 'err');
  }
}

async function deleteProjectPrompt(id) {
  const proj = projectsCache.find((p) => p.id === id);
  const ans = await confirmModal({
    title: 'Xóa dự án Vlog',
    sub: `Dự án: ${proj?.title || id} (${id})`,
    message: 'Thao tác này chỉ xóa thư mục dự án trong vlog/projects/ và không bao giờ đụng vào ảnh/video gốc.',
    okLabel: 'Xóa dự án',
    okClass: 'danger',
    requireMatchText: id,
  });
  if (ans !== 'ok') return;
  try {
    await api(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
    showToast(`Đã xóa dự án "${id}".`, 'ok');
    if (currentId === id) {
      currentId = null;
      currentDetail = null;
      workspaceMountedForId = null;
      clearDirty();
    }
    await loadProjects();
  } catch (e) {
    showToast(`Không thể xóa dự án: ${e.message}`, 'err');
  }
}

async function loadProjects({ useHash = false } = {}) {
  try {
    const { projects } = await api('/api/projects');
    projectsCache = projects || [];
    renderSidebarProjects(projectsCache);

    if (useHash) {
      const parsed = parseUrlHash();
      if (parsed?.view === 'dashboard') return openDashboardView();
      if (parsed?.view === 'system') return openSystemView();
      if (parsed?.view === 'project' && projectsCache.some((p) => p.id === parsed.id)) {
        return selectProject(parsed.id, { tab: parsed.tab || 'overview' });
      }
    }

    if (!currentId && projectsCache.length) {
      await selectProject(projectsCache[0].id);
    } else if (!projectsCache.length) {
      currentView = 'project';
      workspaceMountedForId = null;
      document.getElementById('main').innerHTML = `
        <div class="card">
          <div class="card-head"><h2>Chào mừng đến với Vlog Studio</h2></div>
          <div class="card-body">
            <p style="margin-bottom:12px;color:var(--text-secondary);">Chưa có dự án nào. Bấm <strong>+ Dự án / Challenge mới</strong> ở thanh bên trái để chọn thư mục ảnh/video, nhập ý tưởng và chọn phong cách dựng.</p>
            <button type="button" class="btn primary" id="btnEmptyNew">+ Tạo dự án đầu tiên</button>
          </div>
        </div>`;
      document.getElementById('btnEmptyNew')?.addEventListener('click', openNewProjectModal);
    }
  } catch (e) {
    showToast(`Lỗi tải danh sách dự án: ${e.message}`, 'err');
  }
}

function renderLoadingSkeleton(title) {
  const main = document.getElementById('main');
  workspaceMountedForId = null;
  main.innerHTML = `
    <div class="header">
      <div>
        <h1>${esc(title)}</h1>
        <div class="header-meta">Đang tải dữ liệu...</div>
      </div>
    </div>
    <div class="card">
      <div class="card-body" style="display:flex;flex-direction:column;gap:10px;">
        <div class="skeleton-line" style="width:48%;height:18px;"></div>
        <div class="skeleton-line" style="width:92%;"></div>
        <div class="skeleton-line" style="width:76%;"></div>
        <div class="skeleton-line" style="width:64%;"></div>
      </div>
    </div>`;
}

// =========================================================================
// VIEW: DASHBOARD
// =========================================================================
let dashboardDataCache = null;

async function openDashboardView() {
  if (currentView === 'project' && !(await guardUnsaved())) return;
  const seq = ++viewLoadSeq;
  currentView = 'dashboard';
  updateSidebarNavActive();
  renderSidebarProjects(projectsCache);
  syncUrlHash();
  renderLoadingSkeleton('Tổng quan Challenge (Ambassador Dashboard)');

  try {
    const [, data] = await Promise.all([loadProjectsSidebarOnly(), api('/api/challenges/overview')]);
    if (seq !== viewLoadSeq || currentView !== 'dashboard') return;
    dashboardDataCache = data;
    renderDashboardContent();
  } catch (e) {
    if (seq !== viewLoadSeq) return;
    document.getElementById('main').innerHTML = `
      <div class="card">
        <div class="card-head"><h2>Không tải được Tổng quan Challenge</h2></div>
        <div class="card-body">
          <p class="err-text" style="margin-bottom:10px;">${esc(e.message)}</p>
          <button type="button" class="btn sm primary" id="btnDashRetry">Thử lại</button>
        </div>
      </div>`;
    document.getElementById('btnDashRetry')?.addEventListener('click', openDashboardView);
  }
}

function renderDashboardContent() {
  const data = dashboardDataCache || { totals: {}, items: [] };
  const t = data.totals || {};
  const main = document.getElementById('main');

  let items = [...(data.items || [])];
  if (dashFilter === 'challenge') items = items.filter((x) => x.hasChallenge);
  else if (dashFilter === 'pending') items = items.filter((x) => x.hasChallenge && !x.submittedToBtc);
  else if (dashFilter === 'submitted') items = items.filter((x) => x.submittedToBtc);

  if (dashSearch.trim()) {
    const q = dashSearch.trim().toLowerCase();
    items = items.filter((x) => (x.title || '').toLowerCase().includes(q) || x.id.toLowerCase().includes(q));
  }

  items.sort((a, b) => {
    const dir = dashSortDir === 'asc' ? 1 : -1;
    if (dashSortKey === 'views') return (a.views - b.views) * dir;
    if (dashSortKey === 'score') return (a.avgScore - b.avgScore) * dir;
    if (dashSortKey === 'progress') return (a.completedStages - b.completedStages) * dir;
    const da = parseDeadlineDate(a.deadline)?.getTime() || Number.MAX_SAFE_INTEGER;
    const db = parseDeadlineDate(b.deadline)?.getTime() || Number.MAX_SAFE_INTEGER;
    return (da - db) * dir;
  });

  main.innerHTML = `
    <div class="header">
      <div>
        <h1>Tổng quan Challenge (Ambassador Dashboard)</h1>
        <div class="header-meta">Theo dõi tiến độ dựng video, hạn nộp, trạng thái nộp BTC và tương tác trên các kênh.</div>
      </div>
      <div class="header-actions">
        <button type="button" class="btn sm" id="btnDashCopyMd">Copy báo cáo Markdown</button>
        <button type="button" class="btn sm" id="btnDashExportCsv">Xuất CSV</button>
        <button type="button" class="btn sm primary" id="btnDashNew">+ Challenge mới</button>
        <button type="button" class="btn sm" id="btnDashRefresh">Làm mới</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-label">Tổng dự án / Challenge</div><div class="kpi-val">${t.projects || 0}</div></div>
      <div class="kpi-card"><div class="kpi-label">Đã nộp cho BTC</div><div class="kpi-val" style="color:var(--vu-green-700);">${t.submitted || 0}</div></div>
      <div class="kpi-card"><div class="kpi-label">Tổng link đã đăng</div><div class="kpi-val">${t.links || 0}</div></div>
      <div class="kpi-card"><div class="kpi-label">Lượt xem / Chia sẻ</div><div class="kpi-val">${(t.views || 0).toLocaleString('vi-VN')} <span style="font-size:13px;color:var(--muted);">/ ${(t.shares || 0).toLocaleString('vi-VN')}</span></div></div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Danh sách các đợt Challenge (${items.length})</h2>
        <div class="btn-row">
          <div class="seg-toggle" role="group" aria-label="Lọc trạng thái">
            <button type="button" class="${dashFilter === 'all' ? 'active' : ''}" data-dash-filter="all">Tất cả</button>
            <button type="button" class="${dashFilter === 'challenge' ? 'active' : ''}" data-dash-filter="challenge">Có đề bài</button>
            <button type="button" class="${dashFilter === 'pending' ? 'active' : ''}" data-dash-filter="pending">Chưa nộp BTC</button>
            <button type="button" class="${dashFilter === 'submitted' ? 'active' : ''}" data-dash-filter="submitted">Đã nộp BTC</button>
          </div>
          <input type="search" id="dashSearchInput" value="${esc(dashSearch)}" placeholder="Lọc theo tên..." aria-label="Lọc Challenge theo tên" style="width:180px;padding:4px 8px;font-size:12px;" />
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Challenge / Dự án</th>
              <th class="sortable" data-dash-sort="deadline">Hạn nộp</th>
              <th>Trạng thái</th>
              <th class="sortable" data-dash-sort="progress">Tiến độ</th>
              <th>Tuân thủ</th>
              <th>Link nộp BTC</th>
              <th class="sortable" data-dash-sort="views" title="Lượt xem / Cảm xúc / Bình luận / Chia sẻ">Tương tác (View/React/Cmt/Share)</th>
              <th class="sortable" data-dash-sort="score">Điểm TB</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${
              items
                .map((x) => {
                  const urg = x.hasChallenge && !x.submittedToBtc ? getDeadlineUrgency(x.deadline) : null;
                  const statusLabel = x.submittedToBtc
                    ? '<span class="badge ok">Đã nộp BTC</span>'
                    : x.status === 'ready' || x.hasRender
                      ? '<span class="badge info">Sẵn sàng</span>'
                      : '<span class="badge muted">Đang làm</span>';
                  const linkCell = !x.hasChallenge
                    ? '<span class="badge muted">Chưa gắn đề bài</span>'
                    : `<span class="badge ${x.submittedToBtc ? 'ok' : 'warn'}">${x.submissionsCount} link${x.submittedToBtc ? ' · Đã nộp' : ''}</span>`;
                  return `<tr>
                    <td>
                      <button type="button" class="btn sm" style="border:none;background:none;padding:0;font-weight:700;color:var(--vu-blue-900);text-align:left;" data-open-proj="${esc(x.id)}" data-open-tab="${x.hasChallenge ? 'challenge' : 'overview'}">${esc(x.title)}</button>
                      <div class="mono" style="font-size:11px;color:var(--muted);">${esc(x.id)} · ${esc(x.style)}</div>
                    </td>
                    <td class="mono">
                      ${esc(x.deadline || '-')}
                      ${urg ? `<div><span class="badge ${urg.cls}" style="font-size:10px;margin-top:2px;">${urg.text}</span></div>` : ''}
                    </td>
                    <td>${statusLabel}</td>
                    <td><span class="badge ${x.hasRender ? 'ok' : 'info'}">${x.completedStages}/7 ${x.hasRender ? '· MP4' : ''}</span></td>
                    <td>${x.complianceTotal ? `<span class="badge ${x.complianceOk === x.complianceTotal ? 'ok' : 'warn'}">${x.complianceOk}/${x.complianceTotal}</span>` : '<span class="mono" style="color:var(--muted);">-</span>'}</td>
                    <td>${linkCell}</td>
                    <td class="mono">${(x.views || 0).toLocaleString('vi-VN')} / ${(x.reactions || 0).toLocaleString('vi-VN')} / ${(x.comments || 0).toLocaleString('vi-VN')} / ${(x.shares || 0).toLocaleString('vi-VN')}</td>
                    <td class="mono">${x.avgScore ? `${x.avgScore}/10` : '-'}</td>
                    <td>
                      <div class="btn-row" style="flex-wrap:nowrap;">
                        <button type="button" class="btn sm" data-open-proj="${esc(x.id)}" data-open-tab="${x.hasChallenge ? 'challenge' : 'overview'}">Mở</button>
                        ${x.hasRender ? `<button type="button" class="btn sm" data-open-proj="${esc(x.id)}" data-open-tab="deliver">MP4</button>` : ''}
                      </div>
                    </td>
                  </tr>`;
                })
                .join('') || '<tr><td colspan="9" class="empty-msg">Không có dự án phù hợp bộ lọc.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>`;

  document.getElementById('btnDashNew')?.addEventListener('click', openNewProjectModal);
  document.getElementById('btnDashRefresh')?.addEventListener('click', openDashboardView);
  document.getElementById('btnDashCopyMd')?.addEventListener('click', (e) => {
    const lines = [
      '| Dự án | Hạn nộp | Tiến độ | Nộp BTC | View / React / Cmt / Share | Điểm TB |',
      '| --- | --- | --- | --- | --- | --- |',
      ...items.map(
        (x) =>
          `| ${x.title} | ${x.deadline || '-'} | ${x.completedStages}/7 | ${x.submittedToBtc ? 'Đã nộp' : `${x.submissionsCount} link`} | ${x.views}/${x.reactions}/${x.comments}/${x.shares || 0} | ${x.avgScore || '-'} |`
      ),
    ];
    copyText(lines.join('\n'), e.target);
  });
  document.getElementById('btnDashExportCsv')?.addEventListener('click', () => {
    const header = 'id,title,deadline,completedStages,hasRender,submittedToBtc,submissionsCount,views,reactions,comments,shares,avgScore';
    const rows = items.map((x) =>
      [x.id, `"${String(x.title || '').replace(/"/g, '""')}"`, x.deadline || '', x.completedStages, x.hasRender, x.submittedToBtc, x.submissionsCount, x.views, x.reactions, x.comments, x.shares || 0, x.avgScore].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `vlog-studio-challenges-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    showToast('Đã tải xuống file CSV báo cáo.', 'ok');
  });

  main.querySelectorAll('[data-dash-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dashFilter = btn.dataset.dashFilter;
      renderDashboardContent();
    });
  });
  document.getElementById('dashSearchInput')?.addEventListener('input', (e) => {
    dashSearch = e.target.value;
    renderDashboardContent();
    const inp = document.getElementById('dashSearchInput');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });
  main.querySelectorAll('[data-dash-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.dataset.dashSort;
      if (dashSortKey === k) dashSortDir = dashSortDir === 'asc' ? 'desc' : 'asc';
      else {
        dashSortKey = k;
        dashSortDir = k === 'deadline' ? 'asc' : 'desc';
      }
      renderDashboardContent();
    });
  });
  main.querySelectorAll('[data-open-proj]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectProject(btn.dataset.openProj, { tab: btn.dataset.openTab || 'overview' });
    });
  });
}

// =========================================================================
// VIEW: SYSTEM SETUP & DOCTOR
// =========================================================================
async function openSystemView() {
  if (currentView === 'project' && !(await guardUnsaved())) return;
  const seq = ++viewLoadSeq;
  currentView = 'system';
  updateSidebarNavActive();
  renderSidebarProjects(projectsCache);
  syncUrlHash();
  renderLoadingSkeleton('Thiết lập & Hệ thống (Doctor · CLI · Voice)');

  try {
    const [, data] = await Promise.all([loadProjectsSidebarOnly(), api('/api/system/status')]);
    if (seq !== viewLoadSeq || currentView !== 'system') return;
    if (data.activeSetupJob) {
      setupJobState = data.activeSetupJob;
    } else if (data.lastSetupJob && !setupJobState) {
      setupJobState = data.lastSetupJob;
    }
    renderSystemContent(data);
    if (setupJobState?.status === 'running') {
      startSetupPolling(setupJobState.id);
    }
  } catch (e) {
    if (seq !== viewLoadSeq) return;
    document.getElementById('main').innerHTML = `
      <div class="card">
        <div class="card-head"><h2>Lỗi kiểm tra hệ thống</h2></div>
        <div class="card-body">
          <p class="err-text" style="margin-bottom:10px;">${esc(e.message)}</p>
          <button type="button" class="btn sm primary" id="btnSysRetry">Thử lại</button>
        </div>
      </div>`;
    document.getElementById('btnSysRetry')?.addEventListener('click', openSystemView);
  }
}

function startSetupPolling(jobId) {
  if (setupPollTimer) clearInterval(setupPollTimer);
  setupPollTimer = setInterval(async () => {
    try {
      const st = await api(`/api/jobs/${jobId}`);
      setupJobState = st;
      if (currentView === 'system') {
        const logEl = document.getElementById('sysSetupLog');
        if (logEl) {
          logEl.textContent = st.log || 'Đang cài đặt...';
          logEl.scrollTop = logEl.scrollHeight;
        }
      }
      if (st.status !== 'running') {
        clearInterval(setupPollTimer);
        setupPollTimer = null;
        showToast(
          st.status === 'done'
            ? 'Setup môi trường hoàn tất.'
            : st.status === 'stopped'
              ? 'Đã dừng tác vụ Setup.'
              : 'Setup gặp lỗi, hãy kiểm tra nhật ký.',
          st.status === 'done' ? 'ok' : st.status === 'stopped' ? 'warn' : 'err'
        );
        if (currentView === 'system') {
          const data = await api('/api/system/status');
          renderSystemContent(data);
        }
      }
    } catch {
      clearInterval(setupPollTimer);
      setupPollTimer = null;
    }
  }, 1400);
}

function renderSystemContent(data) {
  const main = document.getElementById('main');
  const isSetupRunning = setupJobState?.status === 'running';
  const setupBtnCls = data.ok ? 'btn sm' : 'btn sm primary';
  const setupBtnLabel = isSetupRunning
    ? 'Đang chạy Setup...'
    : data.ok
      ? 'Chạy lại Setup (Python + Whisper)'
      : 'Chạy Setup tự động (Python + Whisper)';
  const providers = data.providers || [];
  const sysCfg = data.config || {};
  const preferred = sysCfg.preferredProvider || data.preferredProvider || 'auto';
  const autoAgent = sysCfg.autoAgent !== undefined ? Boolean(sysCfg.autoAgent) : data.autoAgent !== false;
  const citUrl = sysCfg.citBaseUrl || data.citBaseUrl || citHealthInfo?.baseUrl || 'http://127.0.0.1:8001';
  const resolvedName = typeof data.resolvedProvider === 'string' ? data.resolvedProvider : data.resolvedProvider?.name || '';
  const defaultLog = 'Bấm "Chạy Setup" phía trên nếu thiếu Python venv, faster-whisper hoặc scenedetect.';

  main.innerHTML = `
    <div class="header">
      <div>
        <h1>Thiết lập &amp; Hệ thống (Doctor · CLI · Voice)</h1>
        <div class="header-meta">Kiểm tra thư viện (ffmpeg, faster-whisper, scenedetect, CIT Voice) và cấu hình CLI AI Agent.</div>
      </div>
      <div class="header-actions">
        <button type="button" class="btn sm" id="btnSysRefresh">Kiểm tra lại</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Cấu hình CLI AI &amp; CIT Voice</h2>
        <span class="mono" style="color:var(--muted);">Ưu tiên: ${esc(preferred)}${resolvedName ? ` (đang dùng: ${esc(resolvedName)})` : ''}</span>
      </div>
      <div class="card-body">
        <form id="sysConfigForm" class="form-grid-3" style="margin-bottom:14px;align-items:end;">
          <label class="field">
            <span>CLI Agent ưu tiên</span>
            <select name="preferredProvider" id="sysPreferredProvider">
              <option value="auto" ${preferred === 'auto' ? 'selected' : ''}>Tự động (auto)</option>
              ${providers.map((p) => `<option value="${esc(p.name)}" ${preferred === p.name ? 'selected' : ''}>${esc(p.name)} ${p.installed ? '(Sẵn sàng)' : '(Chưa cài)'}</option>`).join('')}
            </select>
          </label>
          <label class="field">
            <span>Địa chỉ CIT Voice Studio</span>
            <input type="url" name="citBaseUrl" id="sysCitUrl" value="${esc(citUrl)}" placeholder="http://127.0.0.1:7860" />
          </label>
          <div class="btn-row">
            <label class="check-row" style="font-size:12px;">
              <input type="checkbox" name="autoAgent" ${autoAgent ? 'checked' : ''} />
              <span>Tự động gọi CLI AI</span>
            </label>
            <button type="submit" class="btn sm primary" id="btnSaveSysConfig">Lưu thiết lập</button>
          </div>
        </form>
        <div class="table-wrap">
          <table>
            <thead><tr><th>CLI Provider</th><th>Trạng thái</th><th>Đường dẫn thực thi</th></tr></thead>
            <tbody>
              ${providers
                .map(
                  (p) => `<tr>
                    <td><strong>${esc(p.name)}</strong></td>
                    <td><span class="badge ${p.installed ? 'ok' : 'warn'}">${p.installed ? 'Sẵn sàng' : 'Chưa cài'}</span></td>
                    <td class="mono" style="color:var(--muted);">${esc(p.bin || 'Chưa tìm thấy trong PATH')}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Chẩn đoán CIT Voice Studio</h2>
        <button type="button" class="btn sm" id="btnSysRecheckCit">Kiểm tra CIT</button>
      </div>
      <div class="card-body">
        ${
          citOnline
            ? `<div class="info-banner" style="margin-bottom:8px;">
                <span><strong>CIT Online</strong> · Engine: ${esc(citHealthInfo?.engine || 'CIT')} · Sample rate: ${esc(citHealthInfo?.sampleRate || '-')} · ${citVoicesList.length} giọng</span>
                <button type="button" class="btn sm primary" id="btnSysCitTestSpeak">Nghe thử 1 câu</button>
              </div>
              <div id="sysCitTestAudioWrap" style="margin-bottom:8px;"></div>
              <div class="mono" style="font-size:11.5px;color:var(--muted);">Danh sách giọng: ${esc(citVoicesList.join(', ') || '(không có)')}</div>`
            : `<div class="info-banner warn">
                <span>CIT Voice Studio đang offline tại ${esc(citUrl)}. Hãy khởi động CIT Voice Studio trước khi chạy bước Giọng đọc.</span>
              </div>`
        }
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Kiểm tra môi trường &amp; Thư viện (Doctor)</h2>
        <span class="badge ${data.ok ? 'ok' : 'err'}">${data.ok ? 'Sẵn sàng chạy' : 'Thiếu thành phần'}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Thành phần</th><th>Trạng thái</th><th>Chi tiết</th></tr></thead>
          <tbody>
            ${(data.checks || [])
              .map(
                (c) => `<tr>
                  <td><strong>${esc(c.name)}</strong></td>
                  <td><span class="badge ${c.ok ? 'ok' : c.optional ? 'warn' : 'err'}">${c.ok ? 'OK' : c.optional ? 'Tùy chọn' : 'Thiếu'}</span></td>
                  <td class="mono" style="color:var(--muted);">${esc(c.detail)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Cài đặt Python / Whisper &amp; Nhật ký Setup</h2>
        <div class="btn-row">
          <select id="sysWhisperModel" aria-label="Chọn model Whisper" style="padding:4px 8px;font-size:11.5px;">
            <option value="tiny">tiny</option>
            <option value="base">base</option>
            <option value="small" selected>small</option>
            <option value="medium">medium</option>
            <option value="large-v3">large-v3</option>
          </select>
          <label class="check-row" style="font-size:11.5px;">
            <input type="checkbox" id="sysSkipModel" />
            <span>Bỏ qua tải model</span>
          </label>
          <button type="button" class="${setupBtnCls}" id="btnRunSetup" ${isSetupRunning ? 'disabled' : ''}>${setupBtnLabel}</button>
          ${isSetupRunning ? '<button type="button" class="vs-stop" id="btnStopSetup">Dừng Setup</button>' : ''}
        </div>
      </div>
      <div class="card-body">
        <pre class="log" id="sysSetupLog">${esc(setupJobState?.log || defaultLog)}</pre>
      </div>
    </div>`;

  document.getElementById('btnSysRefresh')?.addEventListener('click', openSystemView);
  document.getElementById('btnSysRecheckCit')?.addEventListener('click', async () => {
    await loadCit({ toastOnResult: true });
    openSystemView();
  });

  document.getElementById('btnSysCitTestSpeak')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnSysCitTestSpeak');
    const wrap = document.getElementById('sysCitTestAudioWrap');
    btn.disabled = true;
    btn.textContent = 'Đang tạo...';
    try {
      const res = await api('/api/system/cit/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Xin chào, đây là giọng đọc thử nghiệm từ Vlog Studio.' }),
      });
      if (wrap && res.audioBase64) {
        const src = `data:${res.contentType || 'audio/wav'};base64,${res.audioBase64}`;
        wrap.innerHTML = `<audio controls autoplay src="${src}"></audio> <span class="mono" style="font-size:11px;color:var(--muted);">${esc(res.voiceId || '')} (${Number(res.durationSeconds || 0).toFixed(1)}s)</span>`;
      }
      showToast('Tạo câu nghe thử thành công.', 'ok', 2200);
    } catch (e) {
      showToast(`Nghe thử thất bại: ${e.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Nghe thử 1 câu';
    }
  });

  document.getElementById('sysConfigForm')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = document.getElementById('btnSaveSysConfig');
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
    try {
      await api('/api/system/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferredProvider: f.preferredProvider.value,
          citBaseUrl: f.citBaseUrl.value.trim(),
          autoAgent: Boolean(f.autoAgent.checked),
        }),
      });
      showToast('Đã lưu cấu hình hệ thống.', 'ok');
      await loadCit();
      openSystemView();
    } catch (e) {
      showToast(`Lưu cấu hình thất bại: ${e.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Lưu thiết lập';
    }
  });

  document.getElementById('btnStopSetup')?.addEventListener('click', async () => {
    if (!setupJobState?.id) return;
    try {
      await api(`/api/jobs/${setupJobState.id}/stop`, { method: 'POST' });
      showToast('Đang dừng tác vụ Setup...', 'warn');
    } catch (e) {
      showToast(e.message, 'err');
    }
  });

  document.getElementById('btnRunSetup')?.addEventListener('click', async () => {
    if (data.ok) {
      const ans = await confirmModal({
        title: 'Chạy lại Setup môi trường',
        message: 'Hệ thống hiện đã đủ thành phần. Bạn có muốn cài đặt lại Python venv / Whisper model?',
        okLabel: 'Chạy lại Setup',
      });
      if (ans !== 'ok') return;
    }
    const model = document.getElementById('sysWhisperModel')?.value || 'small';
    const skipModel = Boolean(document.getElementById('sysSkipModel')?.checked);
    const btn = document.getElementById('btnRunSetup');
    btn.disabled = true;
    btn.textContent = 'Đang khởi chạy...';
    try {
      const { job } = await api('/api/system/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, skipModel }),
      });
      setupJobState = job;
      renderSystemContent(data);
      startSetupPolling(job.id);
    } catch (e) {
      showToast(e.message, 'err');
      btn.disabled = false;
      btn.textContent = setupBtnLabel;
    }
  });
}

// =========================================================================
// PROJECT SELECTION & TARGETED SHELL RENDERING
// =========================================================================
async function selectProject(id, { tab = null, forceFullRender = false } = {}) {
  const switchingProject = currentId !== id || currentView !== 'project';
  if (switchingProject && currentView === 'project' && !(await guardUnsaved())) {
    return;
  }

  const seq = ++viewLoadSeq;
  currentView = 'project';
  updateSidebarNavActive();

  if (switchingProject) {
    currentId = id;
    selectedPreviewMedia = null;
    selectedEventId = null;
    selectedThumbIdx = 0;
    selectedThumbBgIdx = 0;
    segFilter = 'all';
    segSearch = '';
    cueFilter = 'all';
    cueSearch = '';
    fbFilter = 'all';
    qaOnlyErrors = false;
    clearDirty();
  }
  if (tab) {
    currentTab = tab;
  }
  syncUrlHash();

  try {
    if (switchingProject && !workspaceMountedForId) {
      renderLoadingSkeleton('Đang tải dự án...');
    }
    const detail = await api(`/api/projects/${encodeURIComponent(id)}`);
    if (seq !== viewLoadSeq || currentView !== 'project' || currentId !== id) return;

    currentDetail = detail;
    assetCacheVersion = Date.now();

    if (switchingProject || forceFullRender) {
      if (detail.renderMp4) {
        previewAspect = '16:9';
        if (previewMode === 'media') previewMode = 'video';
      } else if (detail.render9x16) {
        previewAspect = '9:16';
        if (previewMode === 'media') previewMode = 'video';
      } else if (previewMode === 'video') {
        previewMode = 'thumb';
      }
    }

    if (detail.activeJob && detail.activeJob.status === 'running') {
      trackJob(detail.activeJob, { skipRender: true });
    } else if (detail.lastJob && detail.lastJob.projectId === id) {
      lastJobState = detail.lastJob;
    }

    await loadProjectsSidebarOnly();
    if (seq !== viewLoadSeq) return;

    if (workspaceMountedForId !== id || forceFullRender) {
      renderProjectShell();
    } else {
      updateProjectShellRegions({ keepVideo: true });
    }
  } catch (e) {
    if (seq !== viewLoadSeq) return;
    showToast(`Không tải được dự án: ${e.message}`, 'err');
  }
}

function trackJob(job, { skipRender = false } = {}) {
  activeJobId = job.id;
  lastJobState = job;
  if (jobPollTimer) clearInterval(jobPollTimer);
  if (jobElapsedTimer) clearInterval(jobElapsedTimer);

  if (!skipRender && currentView === 'project' && currentId === job.projectId && workspaceMountedForId === currentId) {
    renderProjectJobBar();
    renderProjectStepper();
    renderRightPipeline();
  }
  renderSidebarProjects(projectsCache);

  jobElapsedTimer = setInterval(() => {
    const el = document.getElementById('jobElapsedBadge');
    if (el && lastJobState?.status === 'running') {
      el.textContent = formatElapsed(lastJobState.startedAt);
    }
  }, 1000);

  jobPollTimer = setInterval(async () => {
    try {
      const st = await api(`/api/jobs/${activeJobId}`);
      lastJobState = st;
      if (currentView === 'project' && currentId === st.projectId) {
        const logEl = document.getElementById('jobLog');
        if (logEl) {
          logEl.textContent = st.log || `Đang chạy ${st.currentStage || st.stage}...`;
          logEl.scrollTop = logEl.scrollHeight;
        }
        renderProjectJobBar();
      }

      if (st.status !== 'running') {
        clearInterval(jobPollTimer);
        clearInterval(jobElapsedTimer);
        jobPollTimer = null;
        jobElapsedTimer = null;
        const finishedId = st.projectId;
        activeJobId = null;

        if (st.status === 'done') {
          showToast(`Hoàn tất: ${st.stage} (${finishedId})`, 'ok');
        } else if (st.status === 'paused') {
          showToast(`Tạm dừng tại gate "${st.pausedAt}". Hãy kiểm tra và duyệt để chạy tiếp.`, 'warn', 5500);
        } else if (st.status === 'stopped') {
          showToast(`Đã dừng tác vụ ${st.currentStage || st.stage}.`, 'warn');
        } else {
          showToast(`Tác vụ ${st.currentStage || st.stage} gặp lỗi.`, 'err', 5500);
        }

        await loadProjectsSidebarOnly();
        if (currentView === 'project' && currentId === finishedId) {
          const detail = await api(`/api/projects/${encodeURIComponent(finishedId)}`);
          if (currentView === 'project' && currentId === finishedId) {
            currentDetail = detail;
            assetCacheVersion = Date.now();
            updateProjectShellRegions({ keepVideo: false });
          }
        }
      }
    } catch {
      clearInterval(jobPollTimer);
      clearInterval(jobElapsedTimer);
      jobPollTimer = null;
      jobElapsedTimer = null;
    }
  }, 1200);
}

// Pipeline execution actions
async function runStage(stage, aspect = null, extra = {}) {
  if (activeJobId) {
    showToast('Đang có tác vụ chạy, vui lòng đợi hoặc bấm Dừng trước.', 'warn');
    return;
  }
  const targetAspect = aspect || currentDetail?.state?.config?.aspect || '16:9';
  try {
    const { job } = await api(`/api/projects/${encodeURIComponent(currentId)}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage, aspect: targetAspect, useBgm: useBgmPref, ...extra }),
    });
    showToast(`Đã khởi chạy bước "${stage}".`, 'info');
    trackJob(job);
  } catch (e) {
    showToast(e.message, 'err');
  }
}

async function runFullPipeline(autoApprove = false, extra = {}) {
  if (activeJobId) {
    showToast('Đang có tác vụ chạy, vui lòng đợi hoặc bấm Dừng trước.', 'warn');
    return;
  }
  try {
    const aspect = currentDetail?.state?.config?.aspect || '16:9';
    const { job } = await api(`/api/projects/${encodeURIComponent(currentId)}/run-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoApprove, aspect, useBgm: useBgmPref, ...extra }),
    });
    showToast('Đã khởi chạy luồng pipeline.', 'info');
    trackJob(job);
  } catch (e) {
    showToast(e.message, 'err');
  }
}

async function stopActiveJob() {
  if (!activeJobId) return;
  const stopBtn = document.getElementById('btnStopJob');
  if (stopBtn) {
    stopBtn.disabled = true;
    stopBtn.textContent = 'Đang dừng...';
  }
  try {
    const { job } = await api(`/api/jobs/${activeJobId}/stop`, { method: 'POST' });
    lastJobState = job;
    if (jobPollTimer) {
      clearInterval(jobPollTimer);
      jobPollTimer = null;
    }
    if (jobElapsedTimer) {
      clearInterval(jobElapsedTimer);
      jobElapsedTimer = null;
    }
    activeJobId = null;
    showToast('Đã dừng tác vụ.', 'warn');
    await loadProjectsSidebarOnly();
    const detail = await api(`/api/projects/${encodeURIComponent(currentId)}`);
    currentDetail = detail;
    updateProjectShellRegions({ keepVideo: true });
  } catch (e) {
    showToast(e.message, 'err');
    if (stopBtn) {
      stopBtn.disabled = false;
      stopBtn.textContent = 'Dừng';
    }
  }
}

async function approveGate(gate, approved = true) {
  try {
    if (approved) {
      await api(`/api/projects/${encodeURIComponent(currentId)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gate }),
      });
      showToast(`Đã duyệt gate "${gate}".`, 'ok');
    } else {
      await api(`/api/projects/${encodeURIComponent(currentId)}/unapprove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gate }),
      });
      showToast(`Đã hủy duyệt gate "${gate}".`, 'warn');
    }
    await refreshCurrentProjectKeepMedia();
  } catch (e) {
    showToast(e.message, 'err');
  }
}

async function refreshCurrentProjectKeepMedia() {
  const detail = await api(`/api/projects/${encodeURIComponent(currentId)}`);
  currentDetail = detail;
  assetCacheVersion = Date.now();
  await loadProjectsSidebarOnly();
  updateProjectShellRegions({ keepVideo: true });
}

// =========================================================================
// WORKSPACE SHELL & TARGETED REGION RENDERERS
// =========================================================================
function renderProjectShell() {
  const d = currentDetail;
  if (!d) return;
  const main = document.getElementById('main');
  workspaceMountedForId = d.id;

  main.innerHTML = `
    <div id="wsHeader"></div>
    <div id="wsJobBar"></div>
    <div id="wsStepper"></div>
    <div id="wsTabs"></div>
    <div class="workspace-split">
      <div class="workspace-left" id="wsLeftPane"></div>
      <div class="preview-sticky" id="wsRightPanel">
        <div class="card">
          <div class="card-head">
            <h2>Xem trước trực tiếp</h2>
            <div class="btn-row" id="wsPreviewTabsWrap"></div>
          </div>
          <div class="card-body" id="wsPreviewBody"></div>
          <div class="section-divider" id="wsRightPipeline"></div>
        </div>
      </div>
    </div>
  `;

  updateProjectShellRegions({ keepVideo: false });
}

function updateProjectShellRegions({ keepVideo = true } = {}) {
  renderProjectHeader();
  renderProjectJobBar();
  renderProjectStepper();
  renderProjectTabs();
  renderLeftPane();
  if (!keepVideo || !document.getElementById('wsPreviewBody')?.hasChildNodes()) {
    renderRightPreview();
  } else {
    renderRightPreviewControlsState();
  }
  renderRightPipeline();
  updateDirtyIndicators();
}

function renderProjectHeader() {
  const d = currentDetail;
  const el = document.getElementById('wsHeader');
  if (!d || !el) return;
  const dl = d.challenge?.parsed?.deadline;
  const urg = dl && !(d.challenge?.submissions || []).some((s) => s.submittedToBtc) ? getDeadlineUrgency(dl) : null;

  el.innerHTML = `
    <div class="header">
      <div>
        <h1>${esc(d.state.config.title || d.id)}</h1>
        <div class="header-meta">
          <span>ID: ${esc(d.id)} · Phong cách: ${esc(d.stylePreset?.name || d.state.config.style || 'vlog-vui-ve')} · Giọng: ${esc(d.state.config.voice || '(chưa chọn)')} · ${esc(d.state.config.aspect)}</span>
          ${dl ? `<span class="badge ${urg ? urg.cls : 'info'}">Hạn: ${esc(dl)}${urg ? ` (${urg.text})` : ''}</span>` : ''}
          ${d.openBlocking > 0 ? `<span class="badge err">${d.openBlocking} lỗi QA chặn</span>` : ''}
        </div>
      </div>
      <div class="header-actions">
        <button type="button" class="btn sm" id="btnRefresh">Làm mới</button>
      </div>
    </div>`;

  document.getElementById('btnRefresh')?.addEventListener('click', async () => {
    if (!(await guardUnsaved())) return;
    selectProject(d.id, { forceFullRender: true });
  });
}

function renderProjectJobBar() {
  const el = document.getElementById('wsJobBar');
  if (!el) return;
  if (!lastJobState || lastJobState.projectId !== currentId) {
    el.innerHTML = '';
    return;
  }
  const st = lastJobState;
  const isRunning = st.status === 'running';
  const cls = st.status === 'error' ? 'is-error' : st.status === 'paused' ? 'is-paused' : '';
  const stageIdx = st.currentStage && currentDetail?.stages ? currentDetail.stages.indexOf(st.currentStage) + 1 : 0;
  const progressStr = stageIdx > 0 ? ` (${stageIdx}/7)` : '';
  const label = isRunning
    ? `Đang chạy: ${st.currentStage || st.stage}${progressStr}`
    : st.status === 'paused'
      ? `Tạm dừng chờ duyệt gate "${st.pausedAt}"`
      : st.status === 'stopped'
        ? `Đã dừng tác vụ (${st.currentStage || st.stage})`
        : st.status === 'error'
          ? `Lỗi tại ${st.currentStage || st.stage}`
          : `Hoàn tất: ${st.stage}`;

  const pauseTargetTab = st.pausedAt === 'events' ? 'events' : st.pausedAt === 'script' || st.pausedAt === 'script-manual' ? 'voice' : 'qa';

  el.innerHTML = `
    <div class="job-bar ${cls}">
      <div class="job-bar-left">
        ${isRunning ? '<span class="pulse-dot"></span>' : ''}
        <strong>${esc(label)}</strong>
        ${isRunning ? `<span class="badge info" id="jobElapsedBadge">${formatElapsed(st.startedAt)}</span>` : ''}
        <span class="mono" style="color:var(--muted);">job=${esc(st.id)}</span>
      </div>
      <div class="btn-row">
        ${
          st.status === 'paused' && st.pausedAt
            ? `<button type="button" class="btn sm primary" id="btnPausedJump">Mở tab duyệt (${esc(st.pausedAt)})</button>`
            : ''
        }
        ${
          isRunning
            ? '<button type="button" class="vs-stop" id="btnStopJob">Dừng</button>'
            : '<button type="button" class="btn sm" id="btnDismissJob">Ẩn</button>'
        }
      </div>
    </div>`;

  document.getElementById('btnStopJob')?.addEventListener('click', stopActiveJob);
  document.getElementById('btnDismissJob')?.addEventListener('click', () => {
    lastJobState = null;
    renderProjectJobBar();
  });
  document.getElementById('btnPausedJump')?.addEventListener('click', () => switchTab(pauseTargetTab));
}

function renderProjectStepper() {
  const d = currentDetail;
  const el = document.getElementById('wsStepper');
  if (!d || !el) return;
  const doneSet = new Set(d.state.completedStages || []);
  const firstPendingIdx = d.stages.findIndex((s) => !doneSet.has(s));
  const runningStage = lastJobState?.status === 'running' ? lastJobState.currentStage || lastJobState.stage : null;
  const isBusy = Boolean(activeJobId);

  const stageTabMap = {
    ingest: 'events',
    index: 'events',
    script: 'voice',
    voice: 'voice',
    edit: 'qa',
    render: 'deliver',
    deliver: 'deliver',
  };

  el.innerHTML = `
    <div class="stepper">
      ${d.stages
        .map((s, idx) => {
          const isDone = doneSet.has(s);
          const isRunning = runningStage === s;
          const isCurrent = !isRunning && idx === firstPendingIdx;
          const cls = isRunning ? 'running' : isDone ? 'done' : isCurrent ? 'current' : '';
          return `<button type="button" class="step-item ${cls}" data-stepper-stage="${esc(s)}" data-stepper-tab="${esc(stageTabMap[s] || 'overview')}" ${isBusy ? 'disabled' : ''} title="Bấm để xem tab hoặc chạy bước ${esc(s)}">
            <span class="step-num">${isDone ? 'OK' : idx + 1}</span>
            <span class="step-label-col">
              <span class="step-title">${esc(STAGE_LABELS[s] || s)}</span>
              <span class="step-sub">${esc(s)}</span>
            </span>
          </button>`;
        })
        .join('')}
    </div>
    <div class="gate-strip" style="margin-top:8px;">
      <span>Cổng duyệt:</span>
      <button type="button" class="gate-pill ${d.state.approvals.events.approved ? 'ok' : 'pending'}" data-jump-tab="events">
        1. Events: ${d.state.approvals.events.approved ? 'Đã duyệt' : 'Chờ duyệt'}
      </button>
      <button type="button" class="gate-pill ${d.state.approvals.script.approved ? 'ok' : 'pending'}" data-jump-tab="voice">
        2. Script: ${d.state.approvals.script.approved ? 'Đã duyệt' : 'Chờ duyệt'}
      </button>
      <button type="button" class="gate-pill ${d.state.approvals.edit.approved ? 'ok' : 'pending'}" data-jump-tab="qa">
        3. Edit: ${d.state.approvals.edit.approved ? 'Đã duyệt' : 'Chờ duyệt'}
      </button>
    </div>`;

  el.querySelectorAll('[data-jump-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.jumpTab));
  });

  el.querySelectorAll('[data-stepper-stage]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const st = btn.dataset.stepperStage;
      const targetTab = btn.dataset.stepperTab;
      const alreadyDone = doneSet.has(st);
      const warnExtra =
        st === 'index' && alreadyDone
          ? ' Lưu ý: Chạy lại index có thể ghi đè đánh dấu thủ công trong media-index.json.'
          : alreadyDone
            ? ' Bước này đã hoàn tất trước đó, chạy lại sẽ tạo lại dữ liệu bước này.'
            : '';
      const choice = await confirmModal({
        title: `Bước "${STAGE_LABELS[st] || st}" (${st})`,
        sub: alreadyDone ? 'Trạng thái: Đã hoàn tất' : 'Trạng thái: Chưa chạy',
        message: `Bạn muốn chạy bước "${st}" ngay bây giờ hay chuyển sang tab tương ứng để xem trước?${warnExtra}`,
        okLabel: alreadyDone ? `Chạy lại ${st}` : `Chạy ${st}`,
        okClass: alreadyDone ? 'danger' : 'primary',
        secondaryLabel: 'Mở tab liên quan',
      });
      if (choice === 'ok') {
        runStage(st, d.state.config.aspect || '16:9');
      } else if (choice === 'secondary') {
        switchTab(targetTab);
      }
    });
  });
}

function renderProjectTabs() {
  const d = currentDetail;
  const el = document.getElementById('wsTabs');
  if (!d || !el) return;

  const comp = d.compliance || [];
  const compOk = comp.filter((c) => c.ok).length;
  const tabs = [
    { id: 'overview', label: 'Tổng quan & Cấu hình', count: '' },
    {
      id: 'challenge',
      label: 'Đề bài & Kết quả',
      count: comp.length ? `${compOk}/${comp.length}` : '',
      cls: comp.length && compOk === comp.length ? 'ok' : '',
    },
    { id: 'events', label: 'Sự kiện & Index', count: d.events.length ? String(d.events.length) : '' },
    { id: 'voice', label: 'Kịch bản & Giọng đọc', count: d.cues.length ? String(d.cues.length) : '' },
    {
      id: 'qa',
      label: 'QA Thị giác & Feedback',
      count: d.openBlocking > 0 ? `${d.openBlocking} chặn` : d.qaAutoPngs.length ? String(d.qaAutoPngs.length) : '',
      cls: d.openBlocking > 0 ? 'err' : '',
    },
    {
      id: 'deliver',
      label: 'Thành phẩm MP4',
      count: d.renderMp4 || d.render9x16 ? 'MP4' : '',
      cls: d.renderMp4 || d.render9x16 ? 'ok' : '',
    },
    { id: 'publish', label: 'Đăng tải & SEO', count: '' },
  ];

  el.innerHTML = `
    <div class="tabs" role="tablist" aria-label="Các mục làm việc của dự án">
      ${tabs
        .map(
          (t) => `
        <button type="button" role="tab" aria-selected="${currentTab === t.id ? 'true' : 'false'}" class="tab ${currentTab === t.id ? 'active' : ''}" data-tab="${esc(t.id)}">
          <span>${esc(t.label)}</span>
          ${t.count ? `<span class="tab-count ${t.cls || ''}">${esc(t.count)}</span>` : ''}
        </button>`
        )
        .join('')}
    </div>`;

  const tabBtns = [...el.querySelectorAll('[data-tab]')];
  tabBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = tabBtns[(idx + 1) % tabBtns.length];
        next.focus();
        switchTab(next.dataset.tab);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = tabBtns[(idx - 1 + tabBtns.length) % tabBtns.length];
        prev.focus();
        switchTab(prev.dataset.tab);
      } else if (e.key === 'Home') {
        e.preventDefault();
        tabBtns[0].focus();
        switchTab(tabBtns[0].dataset.tab);
      } else if (e.key === 'End') {
        e.preventDefault();
        tabBtns[tabBtns.length - 1].focus();
        switchTab(tabBtns[tabBtns.length - 1].dataset.tab);
      }
    });
  });
}

async function switchTab(nextTab) {
  if (currentTab === nextTab) return;
  if (!(await guardUnsaved())) return;
  currentTab = nextTab;
  syncUrlHash();
  renderProjectTabs();
  renderLeftPane();
}

// =========================================================================
// LEFT PANE TABS
// =========================================================================
function renderLeftPane() {
  const d = currentDetail;
  const leftEl = document.getElementById('wsLeftPane');
  if (!d || !leftEl) return;

  if (currentTab === 'overview') renderTabOverview(leftEl, d);
  else if (currentTab === 'challenge') renderTabChallenge(leftEl, d);
  else if (currentTab === 'events') renderTabEvents(leftEl, d);
  else if (currentTab === 'voice') renderTabVoice(leftEl, d);
  else if (currentTab === 'qa') renderTabQa(leftEl, d);
  else if (currentTab === 'deliver') renderTabDeliver(leftEl, d);
  else if (currentTab === 'publish') renderTabPublish(leftEl, d);

  bindGenericCopyButtons(leftEl);
  updateDirtyIndicators();
}

function bindGenericCopyButtons(root) {
  root.querySelectorAll('[data-copy]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      copyText(el.dataset.copy, el);
    });
  });
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = 'Đã copy';
      setTimeout(() => {
        if (btn.isConnected) btn.textContent = orig;
      }, 1200);
    }
    showToast('Đã copy vào clipboard.', 'ok', 2000);
  } catch {
    showToast('Không tự động copy được, hãy chọn văn bản để copy.', 'warn');
  }
}

// --- TAB 1: OVERVIEW & CONFIG ---
function renderTabOverview(container, d) {
  const cfg = d.state.config || {};
  const evBlockers = d.blockers?.events || [];
  const scBlockers = d.blockers?.script || [];
  const edBlockers = d.blockers?.edit || [];
  const voiceMissing = cfg.voice && citOnline && citVoicesList.length > 0 && !citVoicesList.includes(cfg.voice);
  const activeStyle = stylePresets.find((s) => s.id === (cfg.style || 'vlog-vui-ve')) || d.stylePreset || {};
  const runs = showAllRuns ? d.runs : (d.runs || []).slice(0, 12);

  const renderGateRow = (gateKey, label, tabTarget, blockers) => {
    const info = d.state.approvals?.[gateKey] || {};
    const approved = Boolean(info.approved);
    const rawTs = info.at || info.approvedAt;
    const ts = rawTs ? formatDateTime(rawTs) : '';
    return `
      <div class="comp-row">
        <div style="min-width:0;">
          <strong>${esc(label)}</strong>
          ${approved && ts ? `<span class="mono" style="font-size:11px;color:var(--muted);margin-left:6px;">(${esc(ts)})</span>` : ''}
          ${
            !approved && blockers.length
              ? `<div style="font-size:11.5px;color:var(--vu-amber-700);margin-top:2px;">${blockers.map((b) => esc(b.message)).join(' · ')}</div>`
              : ''
          }
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" data-goto-tab="${esc(tabTarget)}">${!approved && blockers.length ? 'Đi tới sửa' : 'Xem tab'}</button>
          ${
            approved
              ? `<span class="badge ok">Đã duyệt</span><button type="button" class="btn sm" data-unapprove="${esc(gateKey)}">Hủy duyệt</button>`
              : `<button type="button" class="btn sm primary" data-approve="${esc(gateKey)}" ${blockers.length ? 'disabled' : ''}>Duyệt ${esc(gateKey)}</button>`
          }
        </div>
      </div>`;
  };

  container.innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>Duyệt các cổng kiểm soát (Approvals)</h2>
        <span class="mono" style="color:var(--muted);">${d.mediaCount} media · ${d.events.length} sự kiện · ${d.cues.length} cue</span>
      </div>
      <div class="card-body">
        <div class="comp-list">
          ${renderGateRow('events', '1. Duyệt Events (sau Index)', 'events', evBlockers)}
          ${renderGateRow('script', '2. Duyệt Script (sau Kịch bản)', 'voice', scBlockers)}
          ${renderGateRow('edit', '3. Duyệt Edit (sau Dựng & QA)', 'qa', edBlockers)}
        </div>
      </div>
    </div>

    <form class="card" id="configForm">
      <div class="card-head">
        <div class="btn-row">
          <h2>Ý tưởng &amp; Cấu hình phong cách</h2>
          <span class="dirty-pill" data-dirty-badge="config" style="display:none;">Chưa lưu thay đổi</span>
        </div>
        <button type="submit" class="btn sm primary" id="btnSaveConfig">Lưu cấu hình</button>
      </div>
      <div class="card-body" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-grid-2">
          <label class="field">
            <span>Tên dự án</span>
            <input name="title" value="${esc(cfg.title || d.id)}" required />
          </label>
          <label class="field">
            <span>Phong cách dựng (Style Preset)</span>
            <select name="style" id="cfgStyleSelect">
              ${stylePresets.map((s) => `<option value="${esc(s.id)}" ${s.id === (cfg.style || 'vlog-vui-ve') ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </label>
        </div>

        <div id="cfgStyleSwatch" class="scan-result" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span><strong>${esc(activeStyle.name || cfg.style)}</strong>: ${esc(activeStyle.tagline || '')}</span>
          <span class="badge info">${esc(activeStyle.badge || '')}</span>
        </div>

        <label class="field">
          <span>Ý tưởng &amp; định hướng nội dung</span>
          <textarea name="idea" rows="3" placeholder="Mô tả câu chuyện, điểm nhấn hoặc cảm xúc bạn muốn...">${esc(cfg.idea || '')}</textarea>
        </label>

        <div class="form-grid-4">
          <label class="field">
            <span>Giọng đọc AI</span>
            <input name="voice" list="citVoicesDatalist" value="${esc(cfg.voice || '')}" placeholder="Tên giọng CIT" />
            <datalist id="citVoicesDatalist">${citVoicesList.map((v) => `<option value="${esc(v)}"></option>`).join('')}</datalist>
          </label>
          <label class="field">
            <span>Tỉ lệ khung hình</span>
            <select name="aspect">
              <option value="16:9" ${cfg.aspect === '16:9' ? 'selected' : ''}>16:9 (Ngang)</option>
              <option value="9:16" ${cfg.aspect === '9:16' ? 'selected' : ''}>9:16 (Dọc)</option>
              <option value="both" ${cfg.aspect === 'both' ? 'selected' : ''}>Cả hai (16:9 &amp; 9:16)</option>
            </select>
          </label>
          <label class="field">
            <span>Thời lượng</span>
            <input name="target" value="${esc(cfg.target || '5m')}" placeholder="VD: 5m" />
          </label>
          <label class="field">
            <span>Nhạc nền (BGM)</span>
            <select name="music">
              <option value="auto" ${(cfg.music || 'auto') === 'auto' ? 'selected' : ''}>Tự động (auto)</option>
              <option value="none" ${cfg.music === 'none' ? 'selected' : ''}>Không nhạc nền (none)</option>
            </select>
          </label>
        </div>

        ${
          voiceMissing
            ? `<div class="info-banner warn"><span>Cảnh báo: Giọng "${esc(cfg.voice)}" không có trong danh sách giọng CIT đang chạy.</span></div>`
            : ''
        }

        <div class="field">
          <span>Thư mục nguồn media (chỉ đọc)</span>
          <div class="input-with-btn">
            <input name="source" id="cfgSourceInput" value="${esc(cfg.source || cfg.sourceRoot || '')}" placeholder="Đường dẫn thư mục media" />
            <button type="button" class="btn sm" id="btnScanConfigSource">Quét</button>
            <button type="button" class="btn sm" data-copy="${esc(cfg.sourceRoot || cfg.source || '')}">Copy đường dẫn</button>
          </div>
          <div id="cfgSourceHint" class="mono" style="font-size:11px;color:var(--muted);">Đang trỏ tới: ${esc(cfg.sourceRoot || '')}</div>
        </div>
      </div>
    </form>

    <div class="card">
      <div class="card-head">
        <h2>Brief đang gửi cho AI (brief.md)</h2>
        <button type="button" class="btn sm" id="btnToggleBrief">${showBriefCard ? 'Thu gọn' : 'Xem brief.md'}</button>
      </div>
      ${
        showBriefCard
          ? `<div class="card-body"><pre class="log">${esc(d.brief || '(Chưa có brief.md)')}</pre></div>`
          : ''
      }
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Lịch sử chạy (runs.jsonl · ${(d.runs || []).length})</h2>
        ${(d.runs || []).length > 12 ? `<button type="button" class="btn sm" id="btnToggleAllRuns">${showAllRuns ? 'Chỉ hiện 12 dòng' : 'Xem tất cả'}</button>` : ''}
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Thời điểm</th><th>Bước</th><th>Thực hiện</th><th>Trạng thái</th><th>Chi tiết</th></tr></thead>
          <tbody>
            ${
              runs
                .map(
                  (r) => `<tr>
                    <td class="mono">${esc(formatDateTime(r.startedAt))}</td>
                    <td><strong>${esc(r.stage || '-')}</strong></td>
                    <td>${esc(r.actor || '-')}</td>
                    <td><span class="badge ${r.status === 'ok' ? 'ok' : 'err'}">${esc(r.status || '-')}</span></td>
                    <td style="font-size:11.5px;color:var(--muted);">${esc(r.notes || (r.checks ? JSON.stringify(r.checks) : '-'))}</td>
                  </tr>`
                )
                .join('') || '<tr><td colspan="5" class="empty-msg">Chưa có lịch sử chạy.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>`;

  container.querySelectorAll('[data-approve]').forEach((btn) => {
    btn.addEventListener('click', () => approveGate(btn.dataset.approve, true));
  });
  container.querySelectorAll('[data-unapprove]').forEach((btn) => {
    btn.addEventListener('click', () => approveGate(btn.dataset.unapprove, false));
  });
  container.querySelectorAll('[data-goto-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.gotoTab));
  });

  document.getElementById('btnToggleBrief')?.addEventListener('click', () => {
    showBriefCard = !showBriefCard;
    renderLeftPane();
  });
  document.getElementById('btnToggleAllRuns')?.addEventListener('click', () => {
    showAllRuns = !showAllRuns;
    renderLeftPane();
  });

  const form = document.getElementById('configForm');
  form?.addEventListener('input', () => markDirty('config'));
  form?.addEventListener('change', () => markDirty('config'));
  document.getElementById('cfgStyleSelect')?.addEventListener('change', (e) => {
    const s = stylePresets.find((x) => x.id === e.target.value);
    const sw = document.getElementById('cfgStyleSwatch');
    if (s && sw) {
      sw.innerHTML = `<span><strong>${esc(s.name)}</strong>: ${esc(s.tagline)}</span><span class="badge info">${esc(s.badge || '')}</span>`;
    }
  });
  document.getElementById('btnScanConfigSource')?.addEventListener('click', async () => {
    const inp = document.getElementById('cfgSourceInput');
    const hint = document.getElementById('cfgSourceHint');
    try {
      const res = await api('/api/media/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: inp?.value?.trim() || '.' }),
      });
      if (hint) {
        hint.textContent = res.ok
          ? `Tìm thấy ${res.videos} video, ${res.images} ảnh tại ${res.sourceRoot}`
          : res.error || 'Thư mục không hợp lệ';
      }
      showToast(res.ok ? `Tìm thấy ${res.total} file media.` : res.error, res.ok ? 'ok' : 'warn');
    } catch (e) {
      showToast(e.message, 'err');
    }
  });

  form?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = document.getElementById('btnSaveConfig');
    const prevStyle = cfg.style;
    const prevAspect = cfg.aspect;
    const prevVoice = cfg.voice;
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
    try {
      await api(`/api/projects/${encodeURIComponent(currentId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: f.title.value.trim(),
          style: f.style.value,
          idea: f.idea.value,
          voice: f.voice.value.trim(),
          aspect: f.aspect.value,
          target: f.target.value.trim(),
          music: f.music.value,
          source: f.source.value.trim(),
        }),
      });
      clearDirty('config');
      const changedDownstream = prevStyle !== f.style.value || prevAspect !== f.aspect.value || prevVoice !== f.voice.value.trim();
      showToast(
        changedDownstream
          ? 'Đã lưu cấu hình. Lưu ý: Thay đổi phong cách/giọng/tỉ lệ cần chạy lại các bước sau (voice/edit/render).'
          : 'Đã lưu cấu hình dự án.',
        changedDownstream ? 'warn' : 'ok',
        4500
      );
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(`Lưu cấu hình thất bại: ${e.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Lưu cấu hình';
    }
  });
}

// --- TAB 2: CHALLENGE & EVALUATION ---
function renderTabChallenge(container, d) {
  const ch = d.challenge || {
    rawBrief: '',
    parsed: { title: '', deadline: '', format: '', requiredHashtags: [], mandatoryComment: '', objectives: [], angles: [], resourceLinks: [], sideReminders: [] },
    status: 'in_progress',
    manualChecks: { commentPosted: false },
    submissions: [],
    evaluation: { views: 0, reactions: 0, comments: 0, shares: 0, scores: { objective: 0, compliance: 0, quality: 0, creativity: 0 }, lessons: '' },
  };
  const p = ch.parsed || {};
  const comp = d.compliance || [];
  const subs = ch.submissions || [];
  const ev = ch.evaluation || {};
  const sc = ev.scores || {};
  const reminders = p.sideReminders || [];
  const hasParsed = Boolean(p.deadline || p.format || (p.requiredHashtags || []).length || (p.objectives || []).length || p.mandatoryComment);

  const calcAvg = (sObj) => {
    const vals = [sObj.objective, sObj.compliance, sObj.quality, sObj.creativity].map(Number).filter((v) => v > 0);
    return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : '0.0';
  };

  container.innerHTML = `
    <div class="card">
      <div class="card-head">
        <div class="btn-row">
          <h2>Đề bài Challenge (BTC Brief)</h2>
          <span class="dirty-pill" data-dirty-badge="challenge" style="display:none;">Chưa lưu thay đổi</span>
        </div>
        <div class="btn-row">
          <select id="chStatusSelect" aria-label="Trạng thái Challenge" style="padding:4px 8px;font-size:11.5px;">
            <option value="in_progress" ${ch.status === 'in_progress' ? 'selected' : ''}>Đang thực hiện</option>
            <option value="ready" ${ch.status === 'ready' ? 'selected' : ''}>Sẵn sàng nộp</option>
            <option value="submitted" ${ch.status === 'submitted' ? 'selected' : ''}>Đã nộp BTC</option>
          </select>
          <button type="button" class="btn sm" id="btnParseAndSaveChallenge">Phân tích tự động</button>
          <button type="button" class="btn sm primary" id="btnSaveChallengeParsed">Lưu chi tiết đề bài</button>
        </div>
      </div>
      <div class="card-body" style="display:flex;flex-direction:column;gap:12px;">
        <label class="field">
          <span>Nội dung gốc từ BTC</span>
          <textarea id="chRawBrief" rows="4" placeholder="Dán nguyên văn thông báo Mini Challenge từ BTC vào đây...">${esc(ch.rawBrief || '')}</textarea>
        </label>

        <div class="form-grid-2">
          <label class="field">
            <span>Hạn nộp (Deadline)</span>
            <input id="chParsedDeadline" value="${esc(p.deadline || '')}" placeholder="VD: 23:59 20/12/2026" />
          </label>
          <label class="field">
            <span>Hình thức / Thời lượng yêu cầu</span>
            <input id="chParsedFormat" value="${esc(p.format || '')}" placeholder="VD: Video ngắn 1-3 phút" />
          </label>
        </div>

        <label class="field">
          <span>Hashtag bắt buộc (cách nhau bởi dấu cách)</span>
          <input id="chParsedTags" value="${esc((p.requiredHashtags || []).join(' '))}" placeholder="#AIThucChien #VinUni ..." />
        </label>

        <label class="field">
          <span>Comment CTA bắt buộc của BTC</span>
          <div class="input-with-btn">
            <input id="chParsedComment" value="${esc(p.mandatoryComment || '')}" placeholder="Câu comment gắn kèm bài đăng..." />
            ${p.mandatoryComment ? `<button type="button" class="btn sm" data-copy="${esc(p.mandatoryComment)}">Copy</button>` : ''}
          </div>
        </label>

        <div class="form-grid-2">
          <label class="field">
            <span>Mục tiêu Challenge (mỗi dòng 1 ý)</span>
            <textarea id="chParsedObjectives" rows="3" placeholder="Mỗi dòng 1 mục tiêu...">${esc((p.objectives || []).join('\n'))}</textarea>
          </label>
          <label class="field">
            <span>Gợi ý góc kể chuyện (mỗi dòng 1 ý)</span>
            <textarea id="chParsedAngles" rows="3" placeholder="Mỗi dòng 1 góc kể...">${esc((p.angles || []).join('\n'))}</textarea>
          </label>
        </div>

        ${
          (p.resourceLinks || []).length
            ? `<div class="link-chips">${p.resourceLinks.map((l) => `<a class="link-chip" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join('')}</div>`
            : ''
        }

        <div class="btn-row">
          <button type="button" class="btn sm" id="btnPushChallengeToIdea">Đẩy mục tiêu &amp; góc kể sang Ý tưởng dự án</button>
          <button type="button" class="btn sm" id="btnSyncTagsToPublish">Đồng bộ Hashtag sang tab Đăng tải</button>
          <button type="button" class="btn sm" id="btnCopyBtcBundle">Copy bộ nộp bài BTC</button>
        </div>

        <div style="border-top:1px solid var(--line);padding-top:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;flex-wrap:wrap;">
            <span style="font-size:12px;font-weight:600;color:var(--text-secondary);">Nhắc việc phụ (${reminders.length})</span>
            <div class="btn-row">
              <input type="text" id="newReminderInput" placeholder="Thêm nhắc việc mới..." style="padding:3px 8px;font-size:11.5px;width:190px;" />
              <button type="button" class="btn sm" id="btnAddReminder">+ Thêm</button>
            </div>
          </div>
          <div class="comp-list">
            ${reminders
              .map(
                (r, rIdx) => `
              <div class="comp-row">
                <label class="check-row" style="cursor:pointer;flex:1;">
                  <input type="checkbox" data-toggle-reminder="${rIdx}" ${r.done ? 'checked' : ''} />
                  <span>${esc(r.text)}</span>
                </label>
                <div class="btn-row">
                  <span class="badge ${r.done ? 'ok' : 'warn'}">${r.done ? 'Xong' : 'Cần làm'}</span>
                  <button type="button" class="btn sm danger" data-del-reminder="${rIdx}">Xóa</button>
                </div>
              </div>`
              )
              .join('') || '<div class="empty-msg">Chưa có nhắc việc phụ nào.</div>'}
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Checklist tuân thủ tự động</h2>
        ${
          comp.length
            ? `<span class="badge ${comp.every((c) => c.ok) ? 'ok' : 'warn'}">${comp.filter((c) => c.ok).length}/${comp.length} đạt</span>`
            : '<span class="badge muted">Chưa có đề bài</span>'
        }
      </div>
      <div class="card-body">
        ${
          comp.length
            ? `<div class="comp-list">
                ${comp
                  .map((c) => {
                    const fixTab = c.actionTab || (c.id === 'mp4' ? 'deliver' : c.id === 'hashtags' || c.id === 'comment-cta' ? 'publish' : 'challenge');
                    return `<div class="comp-row">
                      <span>${esc(c.label)}</span>
                      <div class="btn-row">
                        <span class="badge ${c.ok ? 'ok' : 'warn'}">${esc(c.detail || (c.ok ? 'Đạt' : 'Chưa xong'))}</span>
                        ${!c.ok && fixTab !== 'challenge' ? `<button type="button" class="btn sm" data-goto-tab="${fixTab}">Đi tới sửa</button>` : ''}
                      </div>
                    </div>`;
                  })
                  .join('')}
              </div>`
            : '<div class="empty-msg">Dán và phân tích đề bài BTC phía trên để tự động tạo checklist tuân thủ.</div>'
        }
        ${
          hasParsed && p.mandatoryComment
            ? `<div style="margin-top:10px;">
                <label class="check-row">
                  <input type="checkbox" id="chkCommentPosted" ${ch.manualChecks?.commentPosted ? 'checked' : ''} />
                  <span>Đã dán Comment CTA bắt buộc dưới bài đăng</span>
                </label>
              </div>`
            : ''
        }
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Link sản phẩm đã đăng (${subs.length})</h2>
        ${subs.length ? `<button type="button" class="btn sm" data-copy="${esc(subs.map((s) => `${s.platform}${s.groupName ? ' (' + s.groupName + ')' : ''}: ${s.url}`).join('\n'))}">Copy tất cả link</button>` : ''}
      </div>
      <div class="card-body">
        <form id="subForm" class="sub-form">
          <select name="platform" aria-label="Nền tảng đăng bài">
            <option value="Facebook">Facebook</option>
            <option value="TikTok">TikTok</option>
            <option value="YouTube">YouTube</option>
            <option value="LinkedIn">LinkedIn</option>
            <option value="Khác">Khác</option>
          </select>
          <input name="groupName" placeholder="Tên nhóm / Kênh" aria-label="Tên nhóm hoặc kênh" />
          <div class="sub-form-row2">
            <input name="url" type="text" required placeholder="https://..." aria-label="Đường link bài đăng" />
            <label class="check-row" style="font-size:12px;"><input type="checkbox" name="submittedToBtc" /> Đã nộp BTC</label>
            <button type="submit" class="btn sm primary" id="btnAddSub">Thêm link</button>
          </div>
        </form>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Nền tảng</th><th>Nhóm / Kênh</th><th>Đường link</th><th>Nộp BTC</th><th></th></tr></thead>
            <tbody>
              ${
                subs
                  .map(
                    (s, idx) => `<tr>
                      <td><strong>${esc(s.platform)}</strong></td>
                      <td>${esc(s.groupName || '-')}</td>
                      <td><a href="${esc(s.url)}" target="_blank" rel="noopener" style="color:var(--vu-brand-primary);word-break:break-all;">${esc(s.url)}</a></td>
                      <td><button type="button" class="btn sm ${s.submittedToBtc ? 'ok' : ''}" data-toggle-btc="${idx}">${s.submittedToBtc ? 'Đã nộp' : 'Chưa nộp'}</button></td>
                      <td><button type="button" class="btn sm danger" data-del-sub="${idx}">Xóa</button></td>
                    </tr>`
                  )
                  .join('') || '<tr><td colspan="5" class="empty-msg">Chưa lưu link bài đăng nào.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <form class="card" id="evalForm">
      <div class="card-head">
        <div class="btn-row">
          <h2>Đánh giá kết quả &amp; Chỉ số tương tác</h2>
          <span class="badge info" id="evalAvgBadge">Điểm TB: ${calcAvg(sc)}/10</span>
          <span class="dirty-pill" data-dirty-badge="evaluation" style="display:none;">Chưa lưu thay đổi</span>
        </div>
        <button type="submit" class="btn sm primary" id="btnSaveEval">Lưu đánh giá</button>
      </div>
      <div class="card-body" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-grid-4">
          <label class="field"><span>Lượt xem (Views)</span><input type="number" min="0" name="views" value="${ev.views || 0}" /></label>
          <label class="field"><span>Cảm xúc (Reactions)</span><input type="number" min="0" name="reactions" value="${ev.reactions || 0}" /></label>
          <label class="field"><span>Bình luận (Comments)</span><input type="number" min="0" name="comments" value="${ev.comments || 0}" /></label>
          <label class="field"><span>Chia sẻ (Shares)</span><input type="number" min="0" name="shares" value="${ev.shares || 0}" /></label>
        </div>
        <div class="form-grid-4">
          <label class="field"><span>Đúng mục tiêu (1-10)</span><input type="number" min="0" max="10" name="sc_objective" value="${sc.objective || 0}" /></label>
          <label class="field"><span>Tuân thủ BTC (1-10)</span><input type="number" min="0" max="10" name="sc_compliance" value="${sc.compliance || 0}" /></label>
          <label class="field"><span>Chất lượng (1-10)</span><input type="number" min="0" max="10" name="sc_quality" value="${sc.quality || 0}" /></label>
          <label class="field"><span>Sáng tạo (1-10)</span><input type="number" min="0" max="10" name="sc_creativity" value="${sc.creativity || 0}" /></label>
        </div>
        <label class="field">
          <span>Bài học rút ra cho Challenge tiếp theo (0 = chưa chấm)</span>
          <textarea name="lessons" rows="3" placeholder="Điều gì làm tốt, điều gì cần cải thiện ở đợt sau...">${esc(ev.lessons || '')}</textarea>
        </label>
      </div>
    </form>`;

  container.querySelectorAll('[data-goto-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.gotoTab));
  });

  ['chRawBrief', 'chParsedDeadline', 'chParsedFormat', 'chParsedTags', 'chParsedComment', 'chParsedObjectives', 'chParsedAngles'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', () => markDirty('challenge'));
  });

  document.getElementById('chStatusSelect')?.addEventListener('change', async (e) => {
    try {
      await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: e.target.value }),
      });
      showToast('Đã cập nhật trạng thái Challenge.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('btnParseAndSaveChallenge')?.addEventListener('click', async () => {
    const rawBrief = document.getElementById('chRawBrief')?.value || '';
    if (!rawBrief.trim()) {
      showToast('Hãy dán nội dung đề bài từ BTC trước khi phân tích.', 'warn');
      document.getElementById('chRawBrief')?.focus();
      return;
    }
    if (hasParsed) {
      const ok = await confirmModal({
        title: 'Phân tích lại đề bài tự động',
        message: 'Các trường hạn nộp, mục tiêu, hashtag đã phân tích trước đó sẽ được cập nhật từ nội dung đề bài gốc.',
        okLabel: 'Phân tích & Lưu',
      });
      if (ok !== 'ok') return;
    }
    const btn = document.getElementById('btnParseAndSaveChallenge');
    btn.disabled = true;
    btn.textContent = 'Đang phân tích...';
    try {
      const { parsed } = await api('/api/challenge/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawBrief }),
      });
      await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawBrief, parsed, syncHashtags: true }),
      });
      clearDirty('challenge');
      showToast('Đã phân tích và lưu đề bài Challenge.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(`Phân tích thất bại: ${e.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Phân tích tự động';
    }
  });

  document.getElementById('btnSaveChallengeParsed')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnSaveChallengeParsed');
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
    try {
      const rawBrief = document.getElementById('chRawBrief')?.value || '';
      const parsed = {
        ...p,
        deadline: document.getElementById('chParsedDeadline')?.value.trim() || '',
        format: document.getElementById('chParsedFormat')?.value.trim() || '',
        requiredHashtags: normalizeHashtags(document.getElementById('chParsedTags')?.value || ''),
        mandatoryComment: document.getElementById('chParsedComment')?.value.trim() || '',
        objectives: (document.getElementById('chParsedObjectives')?.value || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        angles: (document.getElementById('chParsedAngles')?.value || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawBrief, parsed, syncHashtags: true }),
      });
      clearDirty('challenge');
      showToast('Đã lưu chi tiết đề bài Challenge.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Lưu chi tiết đề bài';
    }
  });

  document.getElementById('btnPushChallengeToIdea')?.addEventListener('click', async () => {
    const objs = (document.getElementById('chParsedObjectives')?.value || '').trim();
    const angs = (document.getElementById('chParsedAngles')?.value || '').trim();
    const block = [objs ? `Mục tiêu Challenge:\n${objs}` : '', angs ? `Góc kể gợi ý:\n${angs}` : ''].filter(Boolean).join('\n\n');
    if (!block) {
      showToast('Chưa có mục tiêu hoặc góc kể để đẩy sang Ý tưởng.', 'warn');
      return;
    }
    try {
      const curIdea = d.state.config?.idea || '';
      const nextIdea = curIdea ? `${curIdea}\n\n${block}` : block;
      await api(`/api/projects/${encodeURIComponent(currentId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea: nextIdea }),
      });
      showToast('Đã bổ sung mục tiêu & góc kể vào Ý tưởng dự án (brief.md).', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    }
  });

  document.getElementById('btnSyncTagsToPublish')?.addEventListener('click', async () => {
    const reqTags = normalizeHashtags(document.getElementById('chParsedTags')?.value || '');
    if (!reqTags.length) {
      showToast('Chưa có hashtag bắt buộc để đồng bộ.', 'warn');
      return;
    }
    try {
      const pub = d.publish || { titles: [], thumbnailTexts: [], description: '', hashtags: [] };
      const merged = normalizeHashtags([...(pub.hashtags || []), ...reqTags].join(' '));
      await api(`/api/projects/${encodeURIComponent(currentId)}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...pub, hashtags: merged }),
      });
      showToast(`Đã đồng bộ ${reqTags.length} hashtag sang tab Đăng tải.`, 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    }
  });

  document.getElementById('btnCopyBtcBundle')?.addEventListener('click', (e) => {
    const linkLines = subs.map((s) => `- ${s.platform}${s.groupName ? ` (${s.groupName})` : ''}: ${s.url}`).join('\n');
    const tagsLine = (p.requiredHashtags || []).join(' ');
    const cmt = p.mandatoryComment || '';
    const bundle = [linkLines ? `Link bài đăng:\n${linkLines}` : '', tagsLine ? `Hashtag: ${tagsLine}` : '', cmt ? `Comment CTA: ${cmt}` : '']
      .filter(Boolean)
      .join('\n\n');
    if (!bundle) {
      showToast('Chưa có dữ liệu để copy.', 'warn');
      return;
    }
    copyText(bundle, e.target);
  });

  container.querySelectorAll('[data-toggle-reminder]').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const idx = Number(chk.dataset.toggleReminder);
      const nextReminders = reminders.map((r, i) => (i === idx ? { ...r, done: chk.checked } : r));
      try {
        await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parsed: { ...p, sideReminders: nextReminders } }),
        });
        await refreshCurrentProjectKeepMedia();
      } catch (e) {
        showToast(e.message, 'err');
      }
    });
  });

  document.getElementById('btnAddReminder')?.addEventListener('click', async () => {
    const inp = document.getElementById('newReminderInput');
    const txt = inp?.value.trim();
    if (!txt) return;
    const nextReminders = [...reminders, { text: txt, done: false }];
    try {
      await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parsed: { ...p, sideReminders: nextReminders } }),
      });
      showToast('Đã thêm nhắc việc.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    }
  });

  container.querySelectorAll('[data-del-reminder]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delReminder);
      const nextReminders = reminders.filter((_, i) => i !== idx);
      try {
        await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parsed: { ...p, sideReminders: nextReminders } }),
        });
        showToast('Đã xóa nhắc việc.', 'ok');
        await refreshCurrentProjectKeepMedia();
      } catch (e) {
        showToast(e.message, 'err');
      }
    });
  });

  document.getElementById('chkCommentPosted')?.addEventListener('change', async (e) => {
    try {
      await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ manualChecks: { ...(ch.manualChecks || {}), commentPosted: e.target.checked } }),
      });
      showToast('Đã cập nhật trạng thái comment CTA.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('subForm')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    let urlVal = f.url.value.trim();
    if (!urlVal) return;
    if (!/^https?:\/\//i.test(urlVal)) urlVal = 'https://' + urlVal;
    try {
      new URL(urlVal);
    } catch {
      showToast('Đường link không hợp lệ.', 'err');
      f.url.focus();
      return;
    }
    if (subs.some((s) => s.url.toLowerCase() === urlVal.toLowerCase())) {
      showToast('Link này đã tồn tại trong danh sách.', 'warn');
      return;
    }
    const btn = document.getElementById('btnAddSub');
    btn.disabled = true;
    btn.textContent = 'Đang thêm...';
    try {
      const nextSubs = [
        ...subs,
        {
          platform: f.platform.value,
          groupName: f.groupName.value.trim(),
          url: urlVal,
          submittedToBtc: Boolean(f.submittedToBtc.checked),
          postedAt: new Date().toISOString(),
        },
      ];
      await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissions: nextSubs, status: nextSubs.some((s) => s.submittedToBtc) ? 'submitted' : 'in_progress' }),
      });
      showToast('Đã thêm link bài đăng.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Thêm link';
    }
  });

  container.querySelectorAll('[data-toggle-btc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.toggleBtc);
      const nextSubs = subs.map((s, i) => (i === idx ? { ...s, submittedToBtc: !s.submittedToBtc } : s));
      try {
        await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ submissions: nextSubs, status: nextSubs.some((s) => s.submittedToBtc) ? 'submitted' : 'in_progress' }),
        });
        showToast('Đã cập nhật trạng thái nộp BTC.', 'ok');
        await refreshCurrentProjectKeepMedia();
      } catch (e) {
        showToast(e.message, 'err');
      }
    });
  });

  container.querySelectorAll('[data-del-sub]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delSub);
      const item = subs[idx];
      const ok = await confirmModal({
        title: 'Xóa link bài đăng',
        message: `Bạn có chắc muốn xóa link ${item?.platform || ''}: ${item?.url || ''}?`,
        okLabel: 'Xóa link',
        okClass: 'danger',
      });
      if (ok !== 'ok') return;
      const nextSubs = subs.filter((_, i) => i !== idx);
      try {
        await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ submissions: nextSubs, status: nextSubs.some((s) => s.submittedToBtc) ? 'submitted' : 'in_progress' }),
        });
        showToast('Đã xóa link bài đăng.', 'ok');
        await refreshCurrentProjectKeepMedia();
      } catch (e) {
        showToast(e.message, 'err');
      }
    });
  });

  const evalForm = document.getElementById('evalForm');
  evalForm?.addEventListener('input', () => {
    markDirty('evaluation');
    const f = evalForm;
    const badge = document.getElementById('evalAvgBadge');
    if (badge) {
      badge.textContent = `Điểm TB: ${calcAvg({
        objective: f.sc_objective.value,
        compliance: f.sc_compliance.value,
        quality: f.sc_quality.value,
        creativity: f.sc_creativity.value,
      })}/10`;
    }
  });
  evalForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = document.getElementById('btnSaveEval');
    const clampScore = (v) => Math.max(0, Math.min(10, Number(v || 0)));
    const clampMetric = (v) => Math.max(0, Number(v || 0));
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
    try {
      await api(`/api/projects/${encodeURIComponent(currentId)}/challenge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          evaluation: {
            views: clampMetric(f.views.value),
            reactions: clampMetric(f.reactions.value),
            comments: clampMetric(f.comments.value),
            shares: clampMetric(f.shares.value),
            scores: {
              objective: clampScore(f.sc_objective.value),
              compliance: clampScore(f.sc_compliance.value),
              quality: clampScore(f.sc_quality.value),
              creativity: clampScore(f.sc_creativity.value),
            },
            lessons: f.lessons.value,
          },
        }),
      });
      clearDirty('evaluation');
      showToast('Đã lưu đánh giá kết quả.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Lưu đánh giá';
    }
  });
}

// --- TAB 3: EVENTS & INDEX EDITOR ---
function renderTabEvents(container, d) {
  if (!selectedEventId && d.events.length) {
    selectedEventId = d.events[0].id;
  } else if (selectedEventId && !d.events.some((e) => e.id === selectedEventId)) {
    selectedEventId = d.events[0]?.id || null;
  }
  const evIdx = d.events.findIndex((e) => e.id === selectedEventId);
  const activeEv = evIdx >= 0 ? d.events[evIdx] : null;
  const evBlockers = d.blockers?.events || [];
  const isBusy = Boolean(activeJobId);
  const allSegs = activeEv?.segments || [];

  container.innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>Danh sách sự kiện đã Auto-Index (${d.events.length})</h2>
        <div class="btn-row">
          <button type="button" class="btn sm" data-run-ev-stage="ingest" ${isBusy ? 'disabled' : ''}>Chạy Ingest</button>
          <button type="button" class="btn sm primary" data-run-ev-stage="index" ${isBusy ? 'disabled' : ''}>Chạy Index</button>
          ${
            d.state.approvals.events.approved
              ? '<span class="badge ok">Events đã duyệt</span>'
              : `<button type="button" class="btn sm ok" id="btnApproveEventsTab" ${evBlockers.length ? 'disabled' : ''}>1. Duyệt Events</button>`
          }
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:48px;">ID</th>
              <th style="width:185px;">Xem nhanh</th>
              <th>Tên sự kiện</th>
              <th style="width:68px;">Xử lý</th>
              <th style="width:100px;">Đánh dấu</th>
            </tr>
          </thead>
          <tbody>
            ${
              d.events
                .map((e) => {
                  const isSel = e.id === selectedEventId;
                  const shown = (e.previewMedia || []).slice(0, 3);
                  const extra = Math.max(0, e.segmentCount - shown.length);
                  const strip = shown
                    .map(
                      (m) => `
                      <button type="button" class="ev-thumb-btn" title="${esc(m.path)}" data-preview-media-id="${esc(m.media)}" data-preview-media-type="${esc(m.type)}" data-preview-media-path="${esc(m.path)}" data-preview-media-url="${esc(m.proxyUrl || m.thumbUrl || '')}">
                        ${m.thumbUrl ? `<img src="${esc(m.thumbUrl)}" loading="lazy" alt="${esc(m.path)}" />` : ''}
                        <span class="ev-thumb-type">${m.type === 'video' ? 'VID' : 'IMG'}</span>
                      </button>`
                    )
                    .join('');
                  return `<tr class="${isSel ? 'event-row-active' : ''}">
                    <td class="mono">${esc(e.id)}</td>
                    <td>
                      <div class="ev-preview-strip">
                        ${strip || '<span class="mono" style="color:var(--muted);">-</span>'}
                        ${extra > 0 ? `<span class="ev-thumb-more">+${extra}</span>` : ''}
                      </div>
                    </td>
                    <td>
                      <strong>${esc(e.title)}</strong>
                      <div class="ev-summary-clamp">${esc(e.summary || '')}</div>
                    </td>
                    <td class="mono">${e.activeCount ?? e.segmentCount}/${e.segmentCount}</td>
                    <td>
                      <button type="button" class="btn sm ${isSel ? 'primary' : ''}" data-select-event="${esc(e.id)}">${isSel ? 'Đang xem' : 'Mở Index'}</button>
                    </td>
                  </tr>`;
                })
                .join('') || '<tr><td colspan="5" class="empty-msg">Chưa có sự kiện nào. Bấm Chạy Ingest -> Index.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>

    ${
      activeEv
        ? `<div class="card" id="eventIndexEditor">
            <div class="card-head">
              <div class="btn-row">
                <h2>Đánh dấu nội dung (${esc(activeEv.id)} · ${activeEv.segments.length} mục)</h2>
                <span class="dirty-pill" data-dirty-badge="eventIndex" style="display:none;">Chưa lưu thay đổi</span>
              </div>
              <div class="btn-row">
                <button type="button" class="btn sm" id="btnPrevEvent" ${evIdx <= 0 ? 'disabled' : ''}>Sự kiện trước</button>
                <button type="button" class="btn sm" id="btnNextEvent" ${evIdx >= d.events.length - 1 ? 'disabled' : ''}>Sự kiện sau</button>
                <button type="button" class="btn sm primary" id="btnSaveEventIndex" data-event-id="${esc(activeEv.id)}">Lưu đánh dấu</button>
              </div>
            </div>
            <div class="card-body" style="display:flex;flex-direction:column;gap:12px;">
              <div class="form-grid-2">
                <label class="field">
                  <span>Tên sự kiện (${esc(activeEv.id)})</span>
                  <input id="evTitleEdit" value="${esc(activeEv.title)}" />
                </label>
                <label class="field">
                  <span>Thẻ tags (cách nhau bởi dấu phẩy)</span>
                  <input id="evTagsEdit" value="${esc((activeEv.tags || []).join(', '))}" placeholder="VD: khai-mac, nhom-ban, san-may" />
                </label>
              </div>
              <label class="field">
                <span>Tóm tắt sự kiện</span>
                <input id="evSummaryEdit" value="${esc(activeEv.summary || '')}" />
              </label>

              <div class="filter-toolbar">
                <div class="seg-toggle">
                  <button type="button" class="${segFilter === 'all' ? 'active' : ''}" data-seg-filter="all">Tất cả (${activeEv.segments.length})</button>
                  <button type="button" class="${segFilter === 'active' ? 'active' : ''}" data-seg-filter="active">Đang dùng</button>
                  <button type="button" class="${segFilter === 'excluded' ? 'active' : ''}" data-seg-filter="excluded">Đã loại</button>
                  <button type="button" class="${segFilter === 'nat' ? 'active' : ''}" data-seg-filter="nat">Có NAT</button>
                  <button type="button" class="${segFilter === 'intro' ? 'active' : ''}" data-seg-filter="intro">Intro</button>
                </div>
                <div class="btn-row">
                  <input type="search" id="segSearchInput" value="${esc(segSearch)}" placeholder="Tìm file / mô tả..." aria-label="Tìm trong sự kiện" style="width:165px;padding:4px 8px;font-size:12px;" />
                  <button type="button" class="btn sm" id="btnBatchInclude">Chọn tất cả</button>
                  <button type="button" class="btn sm" id="btnBatchExclude">Bỏ chọn tất cả</button>
                </div>
              </div>

              <div class="media-index-list">
                ${
                  allSegs
                    .map(
                      (s) => `
                  <div class="media-seg-card ${s.excluded ? 'is-excluded' : ''}" data-seg-id="${esc(s.id)}" data-seg-type="${esc(s.type)}" data-seg-duration="${s.duration ?? ''}" data-seg-path="${esc(s.path || '')}" data-seg-nat="${s.speech ? '1' : '0'}" data-seg-intro="${s.introCandidate ? '1' : '0'}">
                    <div>
                      <button type="button" class="media-seg-thumb" title="Xem trước ảnh/video ở khung bên phải" data-preview-media-id="${esc(s.media)}" data-preview-media-type="${esc(s.type)}" data-preview-media-path="${esc(s.path)}" data-preview-media-url="${esc(s.proxyUrl || s.thumbUrl || '')}" data-preview-seg-id="${esc(s.id)}" data-preview-in="${s.in ?? 0}" data-preview-out="${s.out ?? 4}" data-preview-duration="${s.duration ?? ''}">
                        ${s.thumbUrl ? `<img src="${esc(s.thumbUrl)}" loading="lazy" alt="${esc(s.path)}" />` : ''}
                        <span class="ev-thumb-type">${s.type === 'video' ? 'VIDEO' : 'IMAGE'}</span>
                      </button>
                      <div class="media-seg-meta">${esc(s.path)}</div>
                      <div class="media-seg-meta">${esc(s.id)} · ${esc(s.media)}${s.duration ? ` · ${Number(s.duration).toFixed(1)}s` : ''}</div>
                    </div>
                    <div class="media-seg-fields">
                      <div class="media-seg-flags">
                        <label class="check-row"><input type="checkbox" class="seg-include-edit" ${s.excluded ? '' : 'checked'} /> <strong>Đưa vào xử lý</strong></label>
                        ${
                          s.type === 'video'
                            ? `<label class="check-row"><input type="checkbox" class="seg-speech-edit" ${s.speech ? 'checked' : ''} /> <span>Âm thanh gốc (NAT)</span></label>`
                            : ''
                        }
                        <label class="check-row"><input type="checkbox" class="seg-intro-edit" ${s.introCandidate ? 'checked' : ''} /> <span>Nổi bật / Intro</span></label>
                        ${
                          s.type === 'video'
                            ? `<span class="media-seg-times">
                                In <input type="number" step="0.5" min="0" aria-label="Thời gian In (giây)" class="seg-in-edit" value="${s.in ?? 0}" />s
                                Out <input type="number" step="0.5" min="0.5" aria-label="Thời gian Out (giây)" class="seg-out-edit" value="${s.out ?? 4}" />s
                              </span>`
                            : `<span class="media-seg-times">
                                Hiển thị <input type="number" step="0.5" min="0.5" aria-label="Thời lượng hiển thị ảnh (giây)" class="seg-out-edit" value="${Math.max(0.5, Number(s.out ?? 4) - Number(s.in ?? 0))}" />s
                              </span>`
                        }
                      </div>
                      <label class="field">
                        <span>Mô tả nội dung (AI dùng để viết kịch bản &amp; chọn cảnh)</span>
                        <textarea class="cue-input seg-label-edit" rows="2">${esc(s.label || '')}</textarea>
                      </label>
                      <label class="field">
                        <span>Ghi chú thêm (góc quay, lưu ý, không dùng đoạn nào...)</span>
                        <input class="seg-notes-edit" value="${esc(s.notes || '')}" placeholder="VD: Cảnh này có bạn A cười rất vui, giữ lại tiếng cười..." />
                      </label>
                    </div>
                  </div>`
                    )
                    .join('') || '<div class="empty-msg">Sự kiện này chưa có mục media nào.</div>'
                }
                <div class="empty-msg" id="segFilterEmptyMsg" style="display:none;">Không có mục nào khớp bộ lọc.</div>
              </div>
            </div>
          </div>

          <div class="sticky-save-bar" data-sticky-bar="eventIndex" style="display:none;">
            <span>Có thay đổi chưa lưu trong sự kiện <strong>${esc(activeEv.id)}</strong></span>
            <button type="button" class="btn sm primary" id="btnSaveEventIndexSticky">Lưu đánh dấu</button>
          </div>`
        : ''
    }

    <div class="card">
      <div class="card-head">
        <h2>Plan Contact Sheets (${d.planSheets.length})</h2>
        ${d.ingestSheets?.length ? `<button type="button" class="btn sm" id="btnToggleIngestSheets">${showIngestSheets ? 'Ẩn Ingest Sheets' : `Xem Ingest Sheets (${d.ingestSheets.length})`}</button>` : ''}
      </div>
      <div class="card-body">
        <div class="grid-2">
          ${d.planSheets
            .map(
              (s, i) =>
                `<button type="button" class="img-card clickable" data-lb-group="plan" data-lb-idx="${i}"><img src="${fileUrl(s, assetCacheVersion)}" loading="lazy" alt="${esc(s)}" /><div class="cap">${esc(s)}</div></button>`
            )
            .join('') || '<div class="empty-msg">Chưa có contact sheet.</div>'}
        </div>
        ${
          showIngestSheets && d.ingestSheets?.length
            ? `<div style="margin-top:14px;">
                <div class="side-label" style="margin-bottom:8px;">Ingest Contact Sheets (${d.ingestSheets.length})</div>
                <div class="grid-2">
                  ${d.ingestSheets
                    .map(
                      (s, i) =>
                        `<button type="button" class="img-card clickable" data-lb-group="ingest" data-lb-idx="${i}"><img src="${fileUrl(s, assetCacheVersion)}" loading="lazy" alt="${esc(s)}" /><div class="cap">${esc(s)}</div></button>`
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
      </div>
    </div>`;

  container.querySelectorAll('[data-run-ev-stage]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const st = btn.dataset.runEvStage;
      if (st === 'index' && d.events.length > 0) {
        const ok = await confirmModal({
          title: 'Chạy lại Auto-Index',
          message: 'Dự án đã có media-index.json. Chạy lại Index có thể ghi đè các đánh dấu thủ công.',
          okLabel: 'Chạy lại Index',
          okClass: 'danger',
        });
        if (ok !== 'ok') return;
      }
      runStage(st, d.state.config.aspect || '16:9');
    });
  });

  document.getElementById('btnApproveEventsTab')?.addEventListener('click', () => approveGate('events', true));

  container.querySelectorAll('[data-select-event]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.dataset.selectEvent === selectedEventId) return;
      if (!(await guardUnsaved(['eventIndex']))) return;
      selectedEventId = btn.dataset.selectEvent;
      renderLeftPane();
      document.getElementById('eventIndexEditor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  document.getElementById('btnPrevEvent')?.addEventListener('click', async () => {
    if (evIdx > 0 && (await guardUnsaved(['eventIndex']))) {
      selectedEventId = d.events[evIdx - 1].id;
      renderLeftPane();
    }
  });
  document.getElementById('btnNextEvent')?.addEventListener('click', async () => {
    if (evIdx < d.events.length - 1 && (await guardUnsaved(['eventIndex']))) {
      selectedEventId = d.events[evIdx + 1].id;
      renderLeftPane();
    }
  });

  const applyEventSegmentFilters = () => {
    const q = segSearch.trim().toLowerCase();
    let shownCount = 0;
    container.querySelectorAll('.media-seg-card[data-seg-id]').forEach((card) => {
      const excluded = !(card.querySelector('.seg-include-edit')?.checked ?? true);
      const speech = Boolean(card.querySelector('.seg-speech-edit')?.checked);
      const intro = Boolean(card.querySelector('.seg-intro-edit')?.checked);
      let ok = true;
      if (segFilter === 'active' && excluded) ok = false;
      else if (segFilter === 'excluded' && !excluded) ok = false;
      else if (segFilter === 'nat' && !speech) ok = false;
      else if (segFilter === 'intro' && !intro) ok = false;
      if (ok && q) {
        const label = card.querySelector('.seg-label-edit')?.value || '';
        const notes = card.querySelector('.seg-notes-edit')?.value || '';
        const path = card.dataset.segPath || '';
        const segId = card.dataset.segId || '';
        ok =
          path.toLowerCase().includes(q) ||
          label.toLowerCase().includes(q) ||
          notes.toLowerCase().includes(q) ||
          segId.toLowerCase().includes(q);
      }
      card.style.display = ok ? '' : 'none';
      if (ok) shownCount++;
    });
    const emptyEl = document.getElementById('segFilterEmptyMsg');
    if (emptyEl) emptyEl.style.display = allSegs.length > 0 && shownCount === 0 ? 'block' : 'none';
    container.querySelectorAll('[data-seg-filter]').forEach((b) => {
      b.classList.toggle('active', b.dataset.segFilter === segFilter);
    });
  };
  applyEventSegmentFilters();

  container.querySelectorAll('[data-seg-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      segFilter = btn.dataset.segFilter;
      applyEventSegmentFilters();
    });
  });
  document.getElementById('segSearchInput')?.addEventListener('input', (e) => {
    segSearch = e.target.value;
    applyEventSegmentFilters();
  });

  document.getElementById('btnBatchInclude')?.addEventListener('click', () => {
    container.querySelectorAll('.seg-include-edit').forEach((chk) => {
      chk.checked = true;
      chk.closest('.media-seg-card')?.classList.remove('is-excluded');
    });
    markDirty('eventIndex');
  });
  document.getElementById('btnBatchExclude')?.addEventListener('click', () => {
    container.querySelectorAll('.seg-include-edit').forEach((chk) => {
      chk.checked = false;
      chk.closest('.media-seg-card')?.classList.add('is-excluded');
    });
    markDirty('eventIndex');
  });

  const editorEl = document.getElementById('eventIndexEditor');
  editorEl?.addEventListener('input', (e) => {
    markDirty('eventIndex');
    if (e.target.classList.contains('seg-in-edit') || e.target.classList.contains('seg-out-edit')) {
      validateSegmentTrimCard(e.target.closest('.media-seg-card'));
    }
  });
  editorEl?.addEventListener('change', (e) => {
    markDirty('eventIndex');
    if (e.target.classList.contains('seg-include-edit')) {
      e.target.closest('.media-seg-card')?.classList.toggle('is-excluded', !e.target.checked);
    }
  });

  const doSave = () => activeEv && saveEventAnnotations(activeEv.id);
  document.getElementById('btnSaveEventIndex')?.addEventListener('click', doSave);
  document.getElementById('btnSaveEventIndexSticky')?.addEventListener('click', doSave);

  container.querySelectorAll('[data-preview-media-id]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      selectedPreviewMedia = {
        id: el.dataset.previewMediaId,
        type: el.dataset.previewMediaType,
        path: el.dataset.previewMediaPath,
        url: el.dataset.previewMediaUrl,
        segId: el.dataset.previewSegId || null,
        in: el.dataset.previewIn !== undefined ? Number(el.dataset.previewIn) : null,
        out: el.dataset.previewOut !== undefined ? Number(el.dataset.previewOut) : null,
        duration: el.dataset.previewDuration ? Number(el.dataset.previewDuration) : null,
      };
      previewMode = 'media';
      renderRightPreview();
    });
  });

  document.getElementById('btnToggleIngestSheets')?.addEventListener('click', () => {
    showIngestSheets = !showIngestSheets;
    renderLeftPane();
  });

  container.querySelectorAll('[data-lb-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const grp = btn.dataset.lbGroup === 'ingest' ? d.ingestSheets : d.planSheets;
      openLightbox(
        grp.map((s) => ({ src: fileUrl(s, assetCacheVersion), caption: s })),
        Number(btn.dataset.lbIdx || 0)
      );
    });
  });
}

function validateSegmentTrimCard(card) {
  if (!card) return true;
  const type = card.dataset.segType;
  const dur = card.dataset.segDuration ? Number(card.dataset.segDuration) : null;
  const inEl = card.querySelector('.seg-in-edit');
  const outEl = card.querySelector('.seg-out-edit');
  if (type !== 'video') {
    const outVal = Number(outEl?.value ?? 4);
    const ok = Number.isFinite(outVal) && outVal > 0;
    outEl?.classList.toggle('is-invalid', !ok);
    return ok;
  }
  const inVal = Number(inEl?.value ?? 0);
  const outVal = Number(outEl?.value ?? 4);
  const ok = Number.isFinite(inVal) && Number.isFinite(outVal) && inVal >= 0 && outVal > inVal && (!dur || outVal <= dur + 0.5);
  inEl?.classList.toggle('is-invalid', !ok);
  outEl?.classList.toggle('is-invalid', !ok);
  return ok;
}

async function saveEventAnnotations(eventId) {
  const cards = [...document.querySelectorAll('.media-seg-card[data-seg-id]')];
  let hasTrimErr = false;
  const segments = cards.map((card) => {
    if (!validateSegmentTrimCard(card)) hasTrimErr = true;
    const type = card.dataset.segType;
    const inVal = type === 'video' ? Number(card.querySelector('.seg-in-edit')?.value ?? 0) : 0;
    const outVal = Number(card.querySelector('.seg-out-edit')?.value ?? 4);
    return {
      id: card.dataset.segId,
      label: card.querySelector('.seg-label-edit')?.value ?? '',
      notes: card.querySelector('.seg-notes-edit')?.value ?? '',
      excluded: !(card.querySelector('.seg-include-edit')?.checked ?? true),
      speech: type === 'video' ? Boolean(card.querySelector('.seg-speech-edit')?.checked) : false,
      introCandidate: Boolean(card.querySelector('.seg-intro-edit')?.checked),
      in: inVal,
      out: outVal,
    };
  });
  if (hasTrimErr) {
    showToast('Khoảng In/Out chưa hợp lệ (phải thỏa 0 <= In < Out <= thời lượng).', 'err');
    return;
  }

  const titleInput = document.getElementById('evTitleEdit');
  const summaryInput = document.getElementById('evSummaryEdit');
  const tagsInput = document.getElementById('evTagsEdit');
  const tags = (tagsInput?.value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const btn = document.getElementById('btnSaveEventIndex');
  const btn2 = document.getElementById('btnSaveEventIndexSticky');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
  }
  if (btn2) btn2.disabled = true;

  try {
    await api(`/api/projects/${encodeURIComponent(currentId)}/media-index/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId,
        title: titleInput ? titleInput.value : undefined,
        summary: summaryInput ? summaryInput.value : undefined,
        tags,
        segments,
      }),
    });
    clearDirty('eventIndex');
    showToast(`Đã lưu đánh dấu sự kiện ${eventId}.`, 'ok');
    await refreshCurrentProjectKeepMedia();
  } catch (e) {
    showToast(`Lưu đánh dấu thất bại: ${e.message}`, 'err');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Lưu đánh dấu';
    }
    if (btn2) btn2.disabled = false;
  }
}

// --- TAB 4: SCRIPT & VOICE (CUE EDITOR) ---
function validateCueText(text, silent) {
  if (silent) return [];
  const errs = [];
  const t = String(text || '').trim();
  if (!t) errs.push('Thiếu lời đọc (hoặc đánh dấu NAT)');
  const strippedTags = t.replace(/\[[^\]]+\]/g, '');
  if (/\d/.test(strippedTags)) errs.push('Chứa chữ số ngoài [tag] - hãy viết thành chữ');
  const words = strippedTags.split(/\s+/).filter(Boolean).length;
  if (words > 35) errs.push(`Câu hơi dài (${words} từ, nên <= 35 từ)`);
  return errs;
}

function renderTabVoice(container, d) {
  const rawCues = d.cues || [];
  const timingByN = new Map((d.voiceTiming?.cues || []).map((c) => [c.n, c]));
  const totalWords = rawCues.reduce((acc, c) => acc + (c.silent ? 0 : String(c.text || '').trim().split(/\s+/).filter(Boolean).length), 0);
  const estSeconds = d.voiceTiming?.totalSeconds
    ? Number(d.voiceTiming.totalSeconds).toFixed(1)
    : Math.round(totalWords / 2.6 + rawCues.filter((c) => c.silent).reduce((a, c) => a + Number(c.seconds || 3), 0));
  const scBlockers = d.blockers?.script || [];
  const isBusy = Boolean(activeJobId);
  const allCues = rawCues.map((c, idx) => ({ cue: c, idx, timing: timingByN.get(c.n) }));

  container.innerHTML = `
    <div class="card">
      <div class="card-head">
        <div class="btn-row">
          <h2>Kịch bản &amp; Giọng đọc (${rawCues.length} cue · ${totalWords} từ · ~${estSeconds}s / mục tiêu ${esc(d.state.config.target || '5m')})</h2>
          <span class="dirty-pill" data-dirty-badge="cues" style="display:none;">Chưa lưu thay đổi</span>
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" id="btnRunScriptStage" ${isBusy ? 'disabled' : ''}>Tạo Script</button>
          ${rawCues.length ? '<button type="button" class="btn sm primary" id="btnSaveCues">Lưu kịch bản</button>' : ''}
          <button type="button" class="btn sm" id="btnRunVoiceStage" ${isBusy ? 'disabled' : ''}>Sinh lại giọng</button>
          ${
            d.state.approvals.script.approved
              ? '<span class="badge ok">Script đã duyệt</span>'
              : `<button type="button" class="btn sm ok" id="btnApproveScriptTab" ${scBlockers.length ? 'disabled' : ''}>2. Duyệt Script</button>`
          }
        </div>
      </div>
      <div class="card-body" style="padding-bottom:8px;">
        <div class="filter-toolbar">
          <div class="seg-toggle">
            <button type="button" class="${cueFilter === 'all' ? 'active' : ''}" data-cue-filter="all">Tất cả (${rawCues.length})</button>
            <button type="button" class="${cueFilter === 'low' ? 'active' : ''}" data-cue-filter="low">Whisper &lt; 0.7</button>
            <button type="button" class="${cueFilter === 'nat' ? 'active' : ''}" data-cue-filter="nat">Chỉ NAT</button>
          </div>
          <div class="btn-row">
            <input type="search" id="cueSearchInput" value="${esc(cueSearch)}" placeholder="Tìm lời đọc / cue #..." aria-label="Tìm kiếm cue" style="width:180px;padding:4px 8px;font-size:12px;" />
            <span class="mono" style="font-size:11px;color:var(--muted);" title=">= 0.70: Đạt | 0.65-0.69: Cần kiểm tra | < 0.65: Cần sinh lại">Whisper: &gt;=0.70 Đạt</span>
          </div>
        </div>
      </div>
      <div class="table-wrap">
        <table id="cuesTable">
          <thead>
            <tr>
              <th style="width:46px;">Cue</th>
              <th style="width:142px;">Sắc thái &amp; Nhịp</th>
              <th>Lời đọc &amp; Kiểm tra (chỉnh trực tiếp)</th>
              <th style="width:162px;">Whisper &amp; Nghe thử</th>
            </tr>
          </thead>
          <tbody>
            ${
              allCues
                .map(({ cue: c, idx, timing: t }) => {
                  const nn = String(c.n).padStart(2, '0');
                  const sc = c.silent ? '-' : t ? t.score.toFixed(2) : '-';
                  const cls = c.silent ? 'ok' : !t ? 'info' : t.score >= 0.7 ? 'ok' : t.score >= 0.65 ? 'warn' : 'err';
                  const prosody = c.prosody || 'natural';
                  const hasKnownProsody = prosodyOptions.some((o) => o.id === prosody);
                  const opts = hasKnownProsody ? prosodyOptions : [{ id: prosody, label: prosody }, ...prosodyOptions];
                  const valErrs = validateCueText(c.text, c.silent);
                  const voiceVer = d.voiceMeta?.mtimeMs || assetCacheVersion;
                  return `<tr data-cue-idx="${idx}" data-cue-n="${c.n}" data-whisper-score="${t ? t.score : ''}">
                    <td class="mono">#${c.n}</td>
                    <td>
                      <div class="cue-meta-stack">
                        <select class="cue-prosody-edit" aria-label="Sắc thái Cue ${c.n}" style="width:100%;padding:4px 6px;font-size:11.5px;">
                          ${opts.map((p) => `<option value="${esc(p.id)}" ${prosody === p.id ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
                        </select>
                        <label class="check-row" style="font-size:11px;">
                          <input type="checkbox" class="cue-silent-edit" ${c.silent ? 'checked' : ''} /> Âm thanh gốc (NAT)
                        </label>
                        <div class="cue-inline-meta">
                          ${
                            c.silent
                              ? `<span>Thời lượng <input type="number" step="0.5" min="0.5" class="cue-seconds-edit" value="${c.seconds ?? 3}" aria-label="Thời lượng NAT Cue ${c.n}" />s</span>
                                 <select class="cue-audio-edit" aria-label="Kiểu âm thanh NAT Cue ${c.n}">
                                   <option value="nat" ${(c.audio || 'nat') === 'nat' ? 'selected' : ''}>Giữ NAT</option>
                                   <option value="mute" ${c.audio === 'mute' ? 'selected' : ''}>Tắt tiếng</option>
                                 </select>`
                              : `<span>Nghỉ sau <input type="number" step="0.1" min="0" class="cue-pause-edit" value="${c.pauseAfter ?? 0.5}" aria-label="Khoảng nghỉ Cue ${c.n}" />s</span>`
                          }
                        </div>
                      </div>
                    </td>
                    <td>
                      <textarea class="cue-input cue-text-edit ${valErrs.length ? 'is-invalid' : ''}" rows="3" aria-label="Lời đọc Cue ${c.n}" ${c.silent ? 'disabled placeholder="Đoạn dùng âm thanh gốc (NAT), không đọc thuyết minh"' : ''}>${esc(c.text || '')}</textarea>
                      <div class="cue-inline-meta">
                        <input type="text" class="cue-section-edit" value="${esc(c.section || '')}" placeholder="Phần (section)" aria-label="Phần Cue ${c.n}" style="width:110px;" />
                        <input type="text" class="cue-chapter-edit" value="${esc(c.chapterStamp || '')}" placeholder="Mốc chương" aria-label="Mốc chương Cue ${c.n}" style="width:140px;" />
                        ${!c.silent && citOnline ? `<button type="button" class="btn sm" data-preview-cue-idx="${idx}">Nghe thử CIT</button>` : ''}
                      </div>
                      <div class="cue-validation-msg">${valErrs.map((e) => esc(e)).join(' · ')}</div>
                      ${t && t.score < 0.85 && t.recognizedText ? `<div class="cue-whisper-note">Whisper nghe thành: "${esc(t.recognizedText)}"</div>` : ''}
                    </td>
                    <td>
                      <div style="display:flex;flex-direction:column;gap:5px;">
                        <div><span class="badge ${cls}">Whisper: ${sc}</span></div>
                        ${c.silent || !t ? '<span class="mono" style="color:var(--muted);font-size:11px;">Không có file đọc</span>' : `<audio controls preload="none" src="${fileUrl('voice/parts/' + nn + '.wav', voiceVer)}"></audio>`}
                      </div>
                    </td>
                  </tr>`;
                })
                .join('') || '<tr><td colspan="4" class="empty-msg">Chưa có cues.json. Bấm "Tạo Script" trước.</td></tr>'
            }
            <tr id="cueFilterEmptyRow" style="display:none;"><td colspan="4" class="empty-msg">Không có cue nào khớp bộ lọc.</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    ${
      rawCues.length
        ? `<div class="sticky-save-bar" data-sticky-bar="cues" style="display:none;">
            <span>Có chỉnh sửa kịch bản chưa lưu (lưu ý chạy lại Voice sau khi sửa lời)</span>
            <button type="button" class="btn sm primary" id="btnSaveCuesSticky">Lưu kịch bản</button>
          </div>`
        : ''
    }

    <div class="card">
      <div class="card-head">
        <h2>Từ điển phát âm (pronounce.json)</h2>
        <button type="button" class="btn sm" id="btnTogglePronounce">${showPronounceCard ? 'Thu gọn' : 'Mở từ điển'}</button>
      </div>
      ${showPronounceCard ? renderPronounceBody(d.pronounce || {}) : ''}
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Bản thảo kịch bản (script.md)</h2>
        <button type="button" class="btn sm" id="btnToggleScriptMd">${showScriptMdCard ? 'Thu gọn' : 'Xem script.md'}</button>
      </div>
      ${showScriptMdCard ? `<div class="card-body"><pre class="log">${esc(d.scriptMd || '(Chưa có script.md)')}</pre></div>` : ''}
    </div>`;

  document.getElementById('btnApproveScriptTab')?.addEventListener('click', () => approveGate('script', true));
  document.getElementById('btnRunScriptStage')?.addEventListener('click', async () => {
    if (rawCues.length > 0) {
      const ok = await confirmModal({
        title: 'Tạo lại Script',
        message: `Dự án đang có ${rawCues.length} cue. Chạy lại bước script sẽ ghi đè các chỉnh sửa thủ công hiện tại.`,
        okLabel: 'Tạo lại Script',
        okClass: 'danger',
      });
      if (ok !== 'ok') return;
    }
    runStage('script', d.state.config.aspect || '16:9');
  });

  document.getElementById('btnRunVoiceStage')?.addEventListener('click', async () => {
    if (dirtyForms.has('cues')) {
      const ok = await confirmModal({
        title: 'Lưu kịch bản trước khi sinh giọng',
        message: 'Bạn có chỉnh sửa lời đọc chưa lưu. Lưu kịch bản rồi sinh lại giọng ngay?',
        okLabel: 'Lưu & Sinh lại giọng',
      });
      if (ok !== 'ok') return;
      const saved = await saveCuesFromTable({ silentRefresh: true });
      if (!saved) return;
    }
    runStage('voice', d.state.config.aspect || '16:9');
  });

  const applyCueRowFilters = () => {
    const q = cueSearch.trim().toLowerCase();
    let shownCount = 0;
    container.querySelectorAll('tr[data-cue-idx]').forEach((row) => {
      const silent = Boolean(row.querySelector('.cue-silent-edit')?.checked);
      const scoreStr = row.dataset.whisperScore;
      const score = scoreStr !== '' ? Number(scoreStr) : null;
      let ok = true;
      if (cueFilter === 'low' && (silent || score === null || score >= 0.7)) ok = false;
      else if (cueFilter === 'nat' && !silent) ok = false;
      if (ok && q) {
        const cueN = row.dataset.cueN || '';
        const text = row.querySelector('.cue-text-edit')?.value || '';
        const section = row.querySelector('.cue-section-edit')?.value || '';
        ok = cueN.includes(q) || text.toLowerCase().includes(q) || section.toLowerCase().includes(q);
      }
      row.style.display = ok ? '' : 'none';
      if (ok) shownCount++;
    });
    const emptyRow = document.getElementById('cueFilterEmptyRow');
    if (emptyRow) emptyRow.style.display = allCues.length > 0 && shownCount === 0 ? '' : 'none';
    container.querySelectorAll('[data-cue-filter]').forEach((b) => {
      b.classList.toggle('active', b.dataset.cueFilter === cueFilter);
    });
  };
  applyCueRowFilters();

  container.querySelectorAll('[data-cue-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cueFilter = btn.dataset.cueFilter;
      applyCueRowFilters();
    });
  });
  document.getElementById('cueSearchInput')?.addEventListener('input', (e) => {
    cueSearch = e.target.value;
    applyCueRowFilters();
  });

  // Single-audio playback enforcement
  container.querySelectorAll('audio').forEach((aud) => {
    aud.addEventListener('play', () => {
      container.querySelectorAll('audio').forEach((other) => {
        if (other !== aud && !other.paused) other.pause();
      });
    });
  });

  const cuesTable = document.getElementById('cuesTable');
  cuesTable?.addEventListener('input', (e) => {
    markDirty('cues');
    if (e.target.classList.contains('cue-text-edit')) {
      const tr = e.target.closest('tr[data-cue-idx]');
      const silent = Boolean(tr?.querySelector('.cue-silent-edit')?.checked);
      const errs = validateCueText(e.target.value, silent);
      e.target.classList.toggle('is-invalid', errs.length > 0);
      const msgEl = tr?.querySelector('.cue-validation-msg');
      if (msgEl) msgEl.textContent = errs.join(' · ');
    }
  });
  cuesTable?.addEventListener('change', (e) => {
    markDirty('cues');
    if (e.target.classList.contains('cue-silent-edit')) {
      const tr = e.target.closest('tr[data-cue-idx]');
      const ta = tr?.querySelector('.cue-text-edit');
      if (ta) {
        ta.disabled = e.target.checked;
        if (e.target.checked) {
          ta.placeholder = 'Đoạn dùng âm thanh gốc (NAT), không đọc thuyết minh';
          ta.classList.remove('is-invalid');
          const msgEl = tr?.querySelector('.cue-validation-msg');
          if (msgEl) msgEl.textContent = '';
        }
      }
    }
  });

  document.getElementById('btnSaveCues')?.addEventListener('click', () => saveCuesFromTable());
  document.getElementById('btnSaveCuesSticky')?.addEventListener('click', () => saveCuesFromTable());

  container.querySelectorAll('[data-preview-cue-idx]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tr = btn.closest('tr[data-cue-idx]');
      const text = tr?.querySelector('.cue-text-edit')?.value?.trim();
      const prosody = tr?.querySelector('.cue-prosody-edit')?.value || 'natural';
      if (!text) {
        showToast('Nhập lời đọc trước khi nghe thử.', 'warn');
        return;
      }
      btn.disabled = true;
      const orig = btn.textContent;
      btn.textContent = 'Đang tạo...';
      try {
        const res = await api(`/api/projects/${encodeURIComponent(currentId)}/cit/preview-cue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, prosody, voice: d.state.config.voice || '' }),
        });
        if (res.audioBase64) {
          container.querySelectorAll('audio').forEach((other) => {
            if (!other.paused) other.pause();
          });
          const aud = new Audio(`data:${res.contentType || 'audio/wav'};base64,${res.audioBase64}`);
          aud.play().catch(() => {});
          showToast(`Đang phát thử (${Number(res.durationSeconds || 0).toFixed(1)}s).`, 'ok', 2000);
        }
      } catch (e) {
        showToast(e.message, 'err');
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    });
  });

  document.getElementById('btnToggleScriptMd')?.addEventListener('click', () => {
    showScriptMdCard = !showScriptMdCard;
    renderLeftPane();
  });
  document.getElementById('btnTogglePronounce')?.addEventListener('click', () => {
    showPronounceCard = !showPronounceCard;
    renderLeftPane();
  });
  bindPronounceEvents(container, d);
}

function renderPronounceBody(pronounceObj) {
  const entries = Object.entries(pronounceObj || {});
  return `
    <div class="card-body">
      <div class="btn-row" style="margin-bottom:10px;">
        <input type="text" id="pronKeyInput" placeholder="Từ gốc (VD: VinUni)" style="width:160px;" />
        <input type="text" id="pronValInput" placeholder="Cách đọc (VD: Vin U ni)" style="flex:1;min-width:160px;" />
        <button type="button" class="btn sm primary" id="btnAddPronounce">Thêm / Cập nhật</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Từ gốc</th><th>Cách phát âm</th><th style="width:70px;"></th></tr></thead>
          <tbody>
            ${
              entries
                .map(
                  ([k, v]) => `<tr>
                    <td class="mono"><strong>${esc(k)}</strong></td>
                    <td>${esc(v)}</td>
                    <td><button type="button" class="btn sm danger" data-del-pron="${esc(k)}">Xóa</button></td>
                  </tr>`
                )
                .join('') || '<tr><td colspan="3" class="empty-msg">Chưa có từ điển phát âm riêng.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>`;
}

function bindPronounceEvents(container, d) {
  if (!showPronounceCard) return;
  const savePronounce = async (nextMap) => {
    try {
      await api(`/api/projects/${encodeURIComponent(currentId)}/pronounce`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pronounce: nextMap }),
      });
      showToast('Đã lưu từ điển phát âm.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    }
  };
  document.getElementById('btnAddPronounce')?.addEventListener('click', () => {
    const k = document.getElementById('pronKeyInput')?.value.trim();
    const v = document.getElementById('pronValInput')?.value.trim();
    if (!k || !v) {
      showToast('Nhập cả từ gốc và cách phát âm.', 'warn');
      return;
    }
    savePronounce({ ...(d.pronounce || {}), [k]: v });
  });
  container.querySelectorAll('[data-del-pron]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = { ...(d.pronounce || {}) };
      delete next[btn.dataset.delPron];
      savePronounce(next);
    });
  });
}

async function saveCuesFromTable({ silentRefresh = false } = {}) {
  const rows = [...document.querySelectorAll('tr[data-cue-idx]')];
  const baseCues = currentDetail.cues || [];
  const updated = baseCues.map((c, idx) => {
    const row = rows.find((r) => Number(r.dataset.cueIdx) === idx);
    if (!row) return c;
    const textEl = row.querySelector('.cue-text-edit');
    const prosodyEl = row.querySelector('.cue-prosody-edit');
    const silentEl = row.querySelector('.cue-silent-edit');
    const pauseEl = row.querySelector('.cue-pause-edit');
    const secEl = row.querySelector('.cue-seconds-edit');
    const audEl = row.querySelector('.cue-audio-edit');
    const sectionEl = row.querySelector('.cue-section-edit');
    const chapterEl = row.querySelector('.cue-chapter-edit');
    const isSilent = silentEl ? silentEl.checked : Boolean(c.silent);

    const nextCue = {
      ...c,
      text: textEl ? textEl.value : c.text,
      prosody: prosodyEl ? prosodyEl.value : c.prosody,
      silent: isSilent,
      section: sectionEl ? sectionEl.value.trim() : c.section,
      chapterStamp: chapterEl ? chapterEl.value.trim() : c.chapterStamp,
    };
    if (isSilent) {
      if (secEl) nextCue.seconds = Number(secEl.value || 3);
      if (audEl) nextCue.audio = audEl.value;
    } else if (pauseEl) {
      nextCue.pauseAfter = Number(pauseEl.value ?? 0.5);
    }
    return nextCue;
  });

  const btn = document.getElementById('btnSaveCues');
  const btn2 = document.getElementById('btnSaveCuesSticky');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
  }
  if (btn2) btn2.disabled = true;

  try {
    const res = await api(`/api/projects/${encodeURIComponent(currentId)}/cues`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cues: updated }),
    });
    clearDirty('cues');
    const warns = res.validation?.warnings?.length || 0;
    const errs = res.validation?.errors?.length || 0;
    const note = errs ? ` (${errs} lỗi cần sửa trước voice)` : warns ? ` (${warns} cảnh báo)` : '';
    showToast(`Đã lưu ${updated.length} cue${note}. Lưu ý chạy lại Voice nếu đã sửa lời đọc.`, errs ? 'warn' : 'ok', 4200);
    if (!silentRefresh) await refreshCurrentProjectKeepMedia();
    return true;
  } catch (e) {
    showToast(`Lưu kịch bản thất bại: ${e.message}`, 'err');
    return false;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Lưu kịch bản';
    }
    if (btn2) btn2.disabled = false;
  }
}

// --- TAB 5: QA & FEEDBACK ---
function renderTabQa(container, d) {
  const byCue = {};
  for (const p of d.qaAutoPngs || []) {
    const m = p.match(/cue-(\d+)-/);
    if (m) (byCue[m[1]] = byCue[m[1]] || []).push(p);
  }
  const sortedCueEntries = Object.entries(byCue).sort((a, b) => Number(a[0]) - Number(b[0]));
  const cueByN = new Map((d.cues || []).map((c) => [Number(c.n), c]));

  const fbAll = d.feedback || [];
  const fbCuesSet = new Set(fbAll.filter((f) => f.status !== 'verified' && f.cue != null).map((f) => Number(f.cue)));
  const fbFiltered = fbAll.filter((f) => {
    if (fbFilter === 'open' && f.status === 'verified') return false;
    if (fbFilter === 'verified' && f.status !== 'verified') return false;
    return true;
  });

  const shownCueEntries = qaOnlyErrors
    ? sortedCueEntries.filter(([cn]) => fbCuesSet.has(Number(cn)))
    : sortedCueEntries;

  const vr = d.verifyReport;
  const edBlockers = d.blockers?.edit || [];
  const isBusy = Boolean(activeJobId);

  container.innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>Kiểm định EDL &amp; Dựng (Verify)</h2>
        <div class="btn-row">
          <button type="button" class="btn sm" data-run-qa-stage="edit" ${isBusy ? 'disabled' : ''}>Chạy Edit + Verify</button>
          <button type="button" class="btn sm" id="btnRunQaAgent" ${isBusy ? 'disabled' : ''}>Chạy QA Agent</button>
          ${d.qaAutoPngs?.length ? `<a class="btn sm" href="${fileUrl('qa/auto/index.html')}" target="_blank" rel="noopener">Mở lưới QA đầy đủ</a>` : ''}
          ${
            d.state.approvals.edit.approved
              ? '<span class="badge ok">Edit đã duyệt</span>'
              : `<button type="button" class="btn sm ok" id="btnApproveEditTab" ${edBlockers.length ? 'disabled' : ''}>3. Duyệt Edit</button>`
          }
        </div>
      </div>
      <div class="card-body">
        ${
          vr
            ? `<div class="btn-row" style="margin-bottom:6px;">
                <span class="badge ${vr.ok ? 'ok' : 'err'}">${vr.ok ? 'Verify đạt' : 'Verify lỗi'}</span>
                <span class="mono">Lỗi: ${(vr.errors || []).length} · Cảnh báo: ${(vr.warnings || []).length}</span>
                ${vr.manifestCheck ? `<span class="badge ${vr.manifestCheck.ok ? 'ok' : 'err'}">Manifest: ${vr.manifestCheck.ok ? 'Nguyên vẹn' : 'Lỗi'}</span>` : ''}
              </div>
              ${(vr.errors || []).length ? `<div class="blocker-box"><ul>${vr.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}`
            : '<div class="empty-msg">Chưa có verify-report.json. Bấm "Chạy Edit + Verify".</div>'
        }
      </div>
    </div>

    <div class="card" id="qaFeedbackCard">
      <div class="card-head">
        <div class="btn-row">
          <h2>Ghi nhận &amp; Xử lý Feedback QA</h2>
          <span class="badge ${d.openBlocking > 0 ? 'err' : 'ok'}">Lỗi chặn chưa sửa: ${d.openBlocking}</span>
        </div>
        <div class="seg-toggle">
          <button type="button" class="${fbFilter === 'all' ? 'active' : ''}" data-fb-filter="all">Tất cả (${fbAll.length})</button>
          <button type="button" class="${fbFilter === 'open' ? 'active' : ''}" data-fb-filter="open">Chưa sửa</button>
          <button type="button" class="${fbFilter === 'verified' ? 'active' : ''}" data-fb-filter="verified">Đã sửa</button>
        </div>
      </div>
      <div class="card-body">
        <form class="fb" id="feedbackForm">
          <input name="cue" id="fbCueInput" type="number" min="1" placeholder="Cue #" aria-label="Số Cue" />
          <select name="code" aria-label="Loại lỗi QA">
            ${QA_CODE_OPTIONS.map((o) => `<option value="${o.value}">${esc(o.label)}</option>`).join('')}
          </select>
          <select name="severity" aria-label="Mức độ lỗi">
            ${QA_SEVERITY_OPTIONS.map((o) => `<option value="${o.value}">${esc(o.label)}</option>`).join('')}
          </select>
          <input name="message" id="fbMsgInput" required placeholder="Mô tả lỗi cần sửa..." aria-label="Mô tả lỗi QA" />
          <button class="btn primary" type="submit" id="btnSaveFb">Lưu</button>
        </form>
        ${
          fbFiltered
            .map(
              (f) => `
          <div class="feedback-row">
            <div>
              <span class="badge ${f.status === 'verified' ? 'ok' : f.severity === 'blocker' ? 'err' : 'warn'}">${esc(f.status)}/${esc(f.severity)}</span>
              <span class="mono">cue=${f.cue ?? '-'}</span>
              <code>${esc(f.code)}</code>:
              <span>${esc(f.message)}</span>
            </div>
            <div class="btn-row">
              <select class="fb-status-select" data-fb-key="${esc(f.key || f.id)}" aria-label="Cập nhật trạng thái feedback" style="padding:3px 6px;font-size:11px;">
                ${['open', 'planned', 'applied', 'verified'].map((st) => `<option value="${st}" ${f.status === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
              ${
                f.status !== 'verified'
                  ? `<button type="button" class="btn sm ok" data-resolve-fb="${esc(f.key || f.id)}">Đã sửa</button>`
                  : `<button type="button" class="btn sm" data-reopen-fb="${esc(f.key || f.id)}">Mở lại</button>`
              }
            </div>
          </div>`
            )
            .join('') || '<div class="empty-msg">Không có feedback nào.</div>'
        }
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Lưới ảnh QA từng Cue (${sortedCueEntries.length} cue)</h2>
        <div class="btn-row">
          <select id="qaJumpCueSelect" aria-label="Nhảy đến Cue" style="padding:4px 8px;font-size:11.5px;">
            <option value="">Nhảy đến Cue #...</option>
            ${sortedCueEntries.map(([cn]) => `<option value="qaCue-${Number(cn)}">Cue ${Number(cn)}</option>`).join('')}
          </select>
          <label class="check-row" style="font-size:12px;">
            <input type="checkbox" id="chkQaOnlyErrors" ${qaOnlyErrors ? 'checked' : ''} />
            <span>Chỉ cue có lỗi</span>
          </label>
        </div>
      </div>
      <div class="card-body">
        ${
          shownCueEntries
            .map(([cn, imgs]) => {
              const num = Number(cn);
              const cueObj = cueByN.get(num);
              return `
          <div id="qaCue-${num}" style="margin-bottom:18px;">
            <div class="qa-cue-head">
              <div style="min-width:0;">
                <span class="mono" style="font-weight:700;color:var(--vu-brand-primary);">Cue ${num}</span>
                ${cueObj?.section ? `<span class="badge info" style="margin-left:5px;">${esc(cueObj.section)}</span>` : ''}
                ${cueObj?.text ? `<span style="font-size:12px;color:var(--text-secondary);margin-left:6px;">"${esc(cueObj.text.slice(0, 90))}${cueObj.text.length > 90 ? '...' : ''}"</span>` : ''}
              </div>
              <button type="button" class="btn sm" data-report-cue="${num}">+ Báo lỗi Cue ${num}</button>
            </div>
            <div class="grid-3">
              ${imgs
                .map((img) => {
                  const frameMatch = img.match(/-([a-z])\.png$/i);
                  const frameTag = frameMatch ? frameMatch[1].toUpperCase() : '';
                  return `<button type="button" class="img-card clickable" data-qa-lb="${esc(img)}">
                    <img src="${fileUrl(img, assetCacheVersion)}" loading="lazy" alt="Cue ${num} ${frameTag}" />
                    <div class="cap">Cue ${num} ${frameTag ? `· Frame ${frameTag}` : ''}</div>
                  </button>`;
                })
                .join('')}
            </div>
          </div>`;
            })
            .join('') || '<div class="empty-msg">Chưa có ảnh QA (hoặc không có cue khớp bộ lọc).</div>'
        }
      </div>
    </div>`;

  container.querySelectorAll('[data-run-qa-stage]').forEach((btn) => {
    btn.addEventListener('click', () => runStage(btn.dataset.runQaStage, d.state.config.aspect || '16:9'));
  });
  document.getElementById('btnRunQaAgent')?.addEventListener('click', () => runStage('edit', d.state.config.aspect || '16:9', { qaAgent: true }));
  document.getElementById('btnApproveEditTab')?.addEventListener('click', () => approveGate('edit', true));

  container.querySelectorAll('[data-fb-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      fbFilter = btn.dataset.fbFilter;
      renderLeftPane();
    });
  });

  document.getElementById('qaJumpCueSelect')?.addEventListener('change', (e) => {
    if (e.target.value) document.getElementById(e.target.value)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('chkQaOnlyErrors')?.addEventListener('change', (e) => {
    qaOnlyErrors = e.target.checked;
    renderLeftPane();
  });

  container.querySelectorAll('[data-report-cue]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cueInput = document.getElementById('fbCueInput');
      const msgInput = document.getElementById('fbMsgInput');
      if (cueInput) cueInput.value = btn.dataset.reportCue;
      document.getElementById('qaFeedbackCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      msgInput?.focus();
    });
  });

  const allQaImgs = sortedCueEntries.flatMap(([cn, imgs]) =>
    imgs.map((img) => ({ src: fileUrl(img, assetCacheVersion), caption: `Cue ${Number(cn)} (${img})`, rel: img }))
  );
  container.querySelectorAll('[data-qa-lb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = allQaImgs.findIndex((x) => x.rel === btn.dataset.qaLb);
      openLightbox(allQaImgs, Math.max(0, idx));
    });
  });

  document.getElementById('feedbackForm')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = document.getElementById('btnSaveFb');
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
    try {
      await api(`/api/projects/${encodeURIComponent(currentId)}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cue: f.cue.value ? Number(f.cue.value) : null,
          code: f.code.value,
          severity: f.severity.value,
          message: f.message.value.trim(),
        }),
      });
      f.message.value = '';
      showToast('Đã ghi nhận feedback QA.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Lưu';
    }
  });

  const updateFbStatus = async (key, status) => {
    try {
      await api(`/api/projects/${encodeURIComponent(currentId)}/feedback/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, status }),
      });
      showToast(`Đã cập nhật feedback -> ${status}.`, 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    }
  };
  container.querySelectorAll('[data-resolve-fb]').forEach((btn) => {
    btn.addEventListener('click', () => updateFbStatus(btn.dataset.resolveFb, 'verified'));
  });
  container.querySelectorAll('[data-reopen-fb]').forEach((btn) => {
    btn.addEventListener('click', () => updateFbStatus(btn.dataset.reopenFb, 'open'));
  });
  container.querySelectorAll('.fb-status-select').forEach((sel) => {
    sel.addEventListener('change', () => updateFbStatus(sel.dataset.fbKey, sel.value));
  });
}

// --- TAB 6: DELIVER (MP4 & ARTIFACTS) ---
function renderTabDeliver(container, d) {
  const latestRender = (d.runs || []).find((r) => r.stage === 'render' && r.status === 'ok');
  const checksRaw = d.renderChecks || latestRender?.checks || {};
  const checkEntries =
    checksRaw && typeof checksRaw === 'object'
      ? checksRaw['16:9'] || checksRaw['9:16']
        ? Object.entries(checksRaw).filter(([, v]) => v && typeof v === 'object')
        : [['render', checksRaw]]
      : [];
  const frames16 = d.final16x9 || [];
  const frames9 = d.final9x16 || [];
  const allFrames = [...frames16, ...frames9];
  const mp4Meta = d.renderMeta?.mp4;
  const mp49Meta = d.renderMeta?.mp4_9x16;
  const srtMeta = d.renderMeta?.srt;
  const delivs = (d.deliverables || []).filter((x) => x.exists);

  const dlUrl = (rel) => `${fileUrl(rel)}${fileUrl(rel).includes('?') ? '&' : '?'}download=1`;

  container.innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>Xuất &amp; Tải xuống thành phẩm</h2>
        <div class="btn-row">
          <button type="button" class="btn sm" data-run-del-stage="render" data-aspect="16:9" ${activeJobId ? 'disabled' : ''}>Render 16:9</button>
          <button type="button" class="btn sm" data-run-del-stage="render" data-aspect="9:16" ${activeJobId ? 'disabled' : ''}>Render 9:16</button>
          <button type="button" class="btn sm primary" data-run-del-stage="deliver" ${activeJobId ? 'disabled' : ''}>Đóng gói Deliver</button>
        </div>
      </div>
      <div class="card-body" style="display:flex;flex-direction:column;gap:12px;">
        <div class="btn-row">
          ${
            d.renderMp4
              ? `<a class="btn primary" href="${dlUrl(d.renderMp4)}" download="${esc(d.id)}.mp4">Tải MP4 16:9 ${mp4Meta?.size ? `(${formatBytes(mp4Meta.size)})` : ''}</a>`
              : '<span class="badge warn">Chưa có MP4 16:9</span>'
          }
          ${
            d.render9x16
              ? `<a class="btn primary" href="${dlUrl(d.render9x16)}" download="${esc(d.id)}-9x16.mp4">Tải MP4 9:16 ${mp49Meta?.size ? `(${formatBytes(mp49Meta.size)})` : ''}</a>`
              : '<span class="badge muted">Chưa có MP4 9:16</span>'
          }
          ${srtMeta?.path ? `<a class="btn sm" href="${dlUrl(srtMeta.path)}" download="${esc(d.id)}.srt">Tải phụ đề (.srt)</a>` : ''}
          ${
            delivs.length
              ? delivs
                  .filter((item) => !['mp4', 'mp4_9x16', 'srt'].includes(item.key))
                  .map((item) => `<a class="btn sm" href="${dlUrl(item.path)}" download>${esc(item.label || item.path)}${item.size ? ` (${formatBytes(item.size)})` : ''}</a>`)
                  .join('')
              : `${d.chapters ? `<a class="btn sm" href="${dlUrl('deliver/chapters.txt')}" download="chapters.txt">Tải chapters.txt</a>` : ''}
                 ${d.description ? `<a class="btn sm" href="${dlUrl('deliver/DESCRIPTION.md')}" download="DESCRIPTION.md">Tải DESCRIPTION.md</a>` : ''}
                 ${d.transcript ? `<a class="btn sm" href="${dlUrl('deliver/transcript.txt')}" download="transcript.txt">Tải transcript.txt</a>` : ''}`
          }
        </div>
        ${
          checkEntries.length
            ? `<div class="info-banner">
                <span>Thông số kỹ thuật render:</span>
                <span class="mono">
                  ${checkEntries
                    .map(([asp, c]) => {
                      const tp = c.tp ?? c.truePeak;
                      const parts = [
                        c.lufs !== undefined ? `LUFS ${c.lufs}` : '',
                        tp !== undefined ? `TP ${tp} dB` : '',
                        c.driftFrames !== undefined ? `Drift ${c.driftFrames}f` : '',
                        c.blackSegments !== undefined ? `Black ${c.blackSegments}` : '',
                      ].filter(Boolean);
                      return `${esc(asp)}: ${parts.join(' · ') || (c.ok ? 'OK' : 'ERR')}`;
                    })
                    .join(' | ')}
                  · BGM: ${d.hasBgm ? 'Có nhạc nền' : 'Không'}
                </span>
              </div>`
            : ''
        }
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2>Khung hình kiểm chứng từ MP4 cuối (${allFrames.length})</h2></div>
      <div class="card-body">
        ${
          frames16.length
            ? `<div class="grid-3">
                ${frames16
                  .map(
                    (img, i) =>
                      `<button type="button" class="img-card clickable" data-final-lb="${i}"><img src="${fileUrl(img, assetCacheVersion)}" loading="lazy" alt="${esc(img)}" /><div class="cap">${esc(img)}</div></button>`
                  )
                  .join('')}
              </div>`
            : ''
        }
        ${
          frames9.length
            ? `<div style="margin-top:12px;">
                <div class="side-label" style="margin-bottom:8px;">Khung hình 9:16 (${frames9.length})</div>
                <div class="grid-3">
                  ${frames9
                    .map(
                      (img, i) =>
                        `<button type="button" class="img-card clickable" data-final-lb="${frames16.length + i}"><img src="${fileUrl(img, assetCacheVersion)}" loading="lazy" alt="${esc(img)}" /><div class="cap">${esc(img)}</div></button>`
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
        ${!allFrames.length ? '<div class="empty-msg">Chưa có ảnh kiểm chứng. Chạy bước Render để xuất khung hình.</div>' : ''}
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Chương YouTube (chapters.txt)</h2>
        ${d.chapters ? `<button type="button" class="btn sm" data-copy="${esc(d.chapters)}">Copy chương</button>` : ''}
      </div>
      <div class="card-body"><pre class="log">${esc(d.chapters || 'Chưa tạo chapters.txt - bấm "Đóng gói Deliver" để tạo tự động.')}</pre></div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Mô tả kỹ thuật (DESCRIPTION.md)</h2>
        ${d.description ? `<button type="button" class="btn sm" data-copy="${esc(d.description)}">Copy mô tả kỹ thuật</button>` : ''}
      </div>
      <div class="card-body"><pre class="log">${esc(d.description || 'Chưa tạo DESCRIPTION.md - bấm "Đóng gói Deliver" để tạo tự động.')}</pre></div>
    </div>

    ${
      d.transcript || d.promptsMd
        ? `<div class="card">
            <div class="card-head">
              <h2>Tài liệu đi kèm (transcript / prompts)</h2>
              <div class="btn-row">
                ${d.transcript ? `<button type="button" class="btn sm" data-copy="${esc(d.transcript)}">Copy transcript</button>` : ''}
                ${d.promptsMd ? `<button type="button" class="btn sm" data-copy="${esc(d.promptsMd)}">Copy PROMPTS.md</button>` : ''}
              </div>
            </div>
            <div class="card-body" style="display:flex;flex-direction:column;gap:10px;">
              ${d.transcript ? `<div><div class="side-label" style="margin-bottom:4px;">transcript.txt</div><pre class="log">${esc(d.transcript)}</pre></div>` : ''}
              ${d.promptsMd ? `<div><div class="side-label" style="margin-bottom:4px;">PROMPTS.md</div><pre class="log">${esc(d.promptsMd)}</pre></div>` : ''}
            </div>
          </div>`
        : ''
    }`;

  container.querySelectorAll('[data-run-del-stage]').forEach((btn) => {
    btn.addEventListener('click', () => runStage(btn.dataset.runDelStage, btn.dataset.aspect || d.state.config.aspect || '16:9'));
  });
  const lbFrames = allFrames.map((f) => ({ src: fileUrl(f, assetCacheVersion), caption: f }));
  container.querySelectorAll('[data-final-lb]').forEach((btn) => {
    btn.addEventListener('click', () => openLightbox(lbFrames, Number(btn.dataset.finalLb || 0)));
  });
}

// --- TAB 7: PUBLISH & SEO ---
function renderTabPublish(container, d) {
  const pub = d.publish || { titles: [], thumbnailTexts: [], description: '', hashtags: [] };
  const titles = [...(pub.titles || [])];
  const thumbTexts = [...(pub.thumbnailTexts || [])];
  const reqTags = d.challenge?.parsed?.requiredHashtags || [];
  const btcComment = d.challenge?.parsed?.mandatoryComment || '';

  container.innerHTML = `
    ${
      btcComment
        ? `<div class="card">
            <div class="card-head">
              <h2>Comment CTA bắt buộc của BTC</h2>
              <button type="button" class="btn sm primary" data-copy="${esc(btcComment)}">Copy Comment BTC</button>
            </div>
            <div class="card-body" style="font-size:13px;">${esc(btcComment)}</div>
          </div>`
        : ''
    }

    <div class="card">
      <div class="card-head">
        <h2>Tiêu đề video gợi ý (${titles.length})</h2>
        <div class="btn-row">
          <button type="button" class="btn sm" id="btnAddPubTitle">+ Thêm tiêu đề</button>
        </div>
      </div>
      <div class="card-body" id="pubTitlesList">
        ${
          titles
            .map(
              (t, idx) => `
          <div class="title-row" data-pub-title-idx="${idx}">
            <input type="text" class="pub-title-input" value="${esc(t)}" aria-label="Tiêu đề gợi ý ${idx + 1}" />
            <span class="mono" style="font-size:11px;color:${t.length > 100 ? 'var(--vu-amber-700)' : 'var(--muted)'};">${t.length}/100</span>
            <button type="button" class="btn sm" data-copy-title="${idx}">Copy</button>
            <button type="button" class="btn sm danger" data-del-title="${idx}">Xóa</button>
          </div>`
            )
            .join('') || '<div class="empty-msg">Chưa có tiêu đề gợi ý. Bấm "+ Thêm tiêu đề" hoặc chạy Deliver.</div>'
        }
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Chữ hiển thị trên Thumbnail (${thumbTexts.length})</h2>
        <div class="btn-row">
          <button type="button" class="btn sm" id="btnAddPubThumb">+ Thêm dòng chữ</button>
        </div>
      </div>
      <div class="card-body" id="pubThumbsList">
        ${
          thumbTexts
            .map(
              (t, idx) => `
          <div class="title-row" data-pub-thumb-idx="${idx}">
            <input type="text" class="pub-thumb-input" value="${esc(t)}" aria-label="Chữ Thumbnail ${idx + 1}" />
            <button type="button" class="btn sm" data-preview-thumb-btn>Xem thử</button>
            <button type="button" class="btn sm danger" data-del-thumb>Xóa</button>
          </div>`
            )
            .join('') || '<div class="empty-msg">Chưa có gợi ý Thumbnail.</div>'
        }
      </div>
    </div>

    <form class="card" id="publishForm">
      <div class="card-head">
        <div class="btn-row">
          <h2>Mô tả &amp; Hashtag</h2>
          <span class="dirty-pill" data-dirty-badge="publish" style="display:none;">Chưa lưu thay đổi</span>
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" id="btnCopyDesc">Copy mô tả</button>
          <button type="button" class="btn sm" id="btnCopyTags">Copy hashtag</button>
          <button type="button" class="btn sm ok" id="btnCopyFullPost">Copy trọn bộ</button>
          <button type="submit" class="btn sm primary" id="btnSavePublish">Lưu thay đổi</button>
        </div>
      </div>
      <div class="card-body">
        <div class="field-head" style="margin-bottom:6px;">
          <label for="pubDesc">Nội dung mô tả (YouTube / Facebook / TikTok)</label>
          <span class="mono" id="pubDescCounter" style="font-size:11px;color:var(--muted);"></span>
        </div>
        <textarea id="pubDesc" rows="7">${esc(pub.description || '')}</textarea>

        <div class="field-head" style="margin:12px 0 6px;">
          <label for="pubTags">Hashtag (cách nhau bởi dấu cách hoặc xuống dòng)</label>
          <span class="mono" id="pubTagsCounter" style="font-size:11px;color:var(--muted);"></span>
        </div>
        <textarea id="pubTags" rows="3" placeholder="#AIThucChien #VinUni ...">${esc((pub.hashtags || []).join(' '))}</textarea>
        <div id="pubTagChips" class="tag-chips-wrap"></div>
        <div id="pubBtcCompliance" style="margin-top:10px;"></div>

        <div class="btn-row" style="margin-top:12px;">
          <button type="button" class="btn sm" id="btnGoSaveSubmission">Lưu link bài đăng (Tab Challenge)</button>
        </div>
      </div>
    </form>`;

  const updatePublishLiveMetrics = () => {
    const descEl = document.getElementById('pubDesc');
    const tagsEl = document.getElementById('pubTags');
    const descCounter = document.getElementById('pubDescCounter');
    const tagsCounter = document.getElementById('pubTagsCounter');
    const chipsBox = document.getElementById('pubTagChips');
    const compBox = document.getElementById('pubBtcCompliance');

    const descLen = (descEl?.value || '').length;
    if (descCounter) {
      descCounter.textContent = `${descLen.toLocaleString('vi-VN')} ký tự (TikTok <= 2.200 · YouTube <= 5.000)`;
    }

    const tags = normalizeHashtags(tagsEl?.value || '');
    if (tagsCounter) tagsCounter.textContent = `${tags.length} hashtag`;

    const reqSet = new Set(reqTags.map((t) => t.toLowerCase()));
    if (chipsBox) {
      chipsBox.innerHTML = tags
        .map(
          (t, i) => `
        <span class="tag-chip ${reqSet.has(t.toLowerCase()) ? 'btc' : ''}">
          ${esc(t)}
          <button type="button" data-rm-chip="${i}" aria-label="Xóa ${esc(t)}">x</button>
        </span>`
        )
        .join('');
      chipsBox.querySelectorAll('[data-rm-chip]').forEach((b) => {
        b.addEventListener('click', () => {
          const idx = Number(b.dataset.rmChip);
          const next = tags.filter((_, i) => i !== idx);
          tagsEl.value = next.join(' ');
          markDirty('publish');
          updatePublishLiveMetrics();
        });
      });
    }

    if (compBox) {
      if (!reqTags.length) {
        compBox.innerHTML = '';
      } else {
        const curSet = new Set(tags.map((t) => t.toLowerCase()));
        const missing = reqTags.filter((t) => !curSet.has(t.toLowerCase()));
        if (missing.length) {
          compBox.innerHTML = `
            <div class="info-banner warn">
              <span>Thiếu ${missing.length} hashtag bắt buộc của BTC: <strong class="mono">${esc(missing.join(' '))}</strong></span>
              <button type="button" class="btn sm primary" id="btnFixBtcTags">Bổ sung hashtag BTC</button>
            </div>`;
          document.getElementById('btnFixBtcTags')?.addEventListener('click', () => {
            tagsEl.value = normalizeHashtags([...tags, ...missing].join(' ')).join(' ');
            markDirty('publish');
            updatePublishLiveMetrics();
          });
        } else {
          compBox.innerHTML = `<div class="info-banner"><span>Đủ ${reqTags.length}/${reqTags.length} hashtag bắt buộc của BTC.</span></div>`;
        }
      }
    }
  };

  updatePublishLiveMetrics();

  document.getElementById('pubDesc')?.addEventListener('input', () => {
    markDirty('publish');
    updatePublishLiveMetrics();
  });
  document.getElementById('pubTags')?.addEventListener('input', () => {
    markDirty('publish');
    updatePublishLiveMetrics();
  });

  const collectPubListsFromDom = () => {
    const nextTitles = [...container.querySelectorAll('.pub-title-input')].map((i) => i.value.trim()).filter(Boolean);
    const nextThumbs = [...container.querySelectorAll('.pub-thumb-input')].map((i) => i.value.trim()).filter(Boolean);
    return { nextTitles, nextThumbs };
  };

  const bindTitleRow = (row) => {
    const inp = row.querySelector('.pub-title-input');
    const counter = row.querySelector('.mono');
    inp?.addEventListener('input', () => {
      markDirty('publish');
      if (counter) {
        counter.textContent = `${inp.value.length}/100`;
        counter.style.color = inp.value.length > 100 ? 'var(--vu-amber-700)' : 'var(--muted)';
      }
    });
    row.querySelector('[data-copy-title]')?.addEventListener('click', (e) => {
      if (inp) copyText(inp.value, e.target);
    });
    row.querySelector('[data-del-title]')?.addEventListener('click', () => {
      row.remove();
      markDirty('publish');
    });
  };

  const bindThumbRow = (row) => {
    const inp = row.querySelector('.pub-thumb-input');
    inp?.addEventListener('input', () => markDirty('publish'));
    row.querySelector('[data-preview-thumb-btn]')?.addEventListener('click', () => {
      const allRows = [...container.querySelectorAll('#pubThumbsList .title-row')];
      const idx = Math.max(0, allRows.indexOf(row));
      if (!currentDetail.publish) currentDetail.publish = { titles: [], thumbnailTexts: [], description: '', hashtags: [] };
      currentDetail.publish.thumbnailTexts = allRows.map((r) => r.querySelector('.pub-thumb-input')?.value?.trim() || '');
      selectedThumbIdx = idx;
      previewMode = 'thumb';
      renderRightPreview();
    });
    row.querySelector('[data-del-thumb]')?.addEventListener('click', () => {
      row.remove();
      markDirty('publish');
    });
  };

  container.querySelectorAll('#pubTitlesList .title-row').forEach(bindTitleRow);
  container.querySelectorAll('#pubThumbsList .title-row').forEach(bindThumbRow);

  document.getElementById('btnAddPubTitle')?.addEventListener('click', () => {
    const list = document.getElementById('pubTitlesList');
    const empty = list.querySelector('.empty-msg');
    if (empty) empty.remove();
    const row = document.createElement('div');
    row.className = 'title-row';
    row.innerHTML = `
      <input type="text" class="pub-title-input" value="" placeholder="Nhập tiêu đề mới..." aria-label="Tiêu đề gợi ý mới" />
      <span class="mono" style="font-size:11px;color:var(--muted);">0/100</span>
      <button type="button" class="btn sm" data-copy-title>Copy</button>
      <button type="button" class="btn sm danger" data-del-title>Xóa</button>`;
    list.appendChild(row);
    bindTitleRow(row);
    row.querySelector('input')?.focus();
    markDirty('publish');
  });

  document.getElementById('btnAddPubThumb')?.addEventListener('click', () => {
    const list = document.getElementById('pubThumbsList');
    const empty = list.querySelector('.empty-msg');
    if (empty) empty.remove();
    const row = document.createElement('div');
    row.className = 'title-row';
    row.innerHTML = `
      <input type="text" class="pub-thumb-input" value="" placeholder="Nhập chữ Thumbnail mới..." aria-label="Chữ Thumbnail mới" />
      <button type="button" class="btn sm" data-preview-thumb-btn>Xem thử</button>
      <button type="button" class="btn sm danger" data-del-thumb>Xóa</button>`;
    list.appendChild(row);
    bindThumbRow(row);
    row.querySelector('input')?.focus();
    markDirty('publish');
  });

  document.getElementById('btnCopyDesc')?.addEventListener('click', (e) => copyText(document.getElementById('pubDesc').value, e.target));
  document.getElementById('btnCopyTags')?.addEventListener('click', (e) => {
    const tags = normalizeHashtags(document.getElementById('pubTags').value);
    copyText(tags.join(' '), e.target);
  });
  document.getElementById('btnCopyFullPost')?.addEventListener('click', (e) => {
    const firstTitle = container.querySelector('.pub-title-input')?.value?.trim() || '';
    const desc = document.getElementById('pubDesc').value.trim();
    const tags = normalizeHashtags(document.getElementById('pubTags').value).join(' ');
    const full = [firstTitle, desc, tags].filter(Boolean).join('\n\n');
    copyText(full, e.target);
  });
  document.getElementById('btnGoSaveSubmission')?.addEventListener('click', () => switchTab('challenge'));

  document.getElementById('publishForm')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = document.getElementById('btnSavePublish');
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
    try {
      const { nextTitles, nextThumbs } = collectPubListsFromDom();
      const desc = document.getElementById('pubDesc').value;
      const hashtags = normalizeHashtags(document.getElementById('pubTags').value);
      await api(`/api/projects/${encodeURIComponent(currentId)}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...pub,
          titles: nextTitles,
          thumbnailTexts: nextThumbs,
          description: desc,
          hashtags,
        }),
      });
      clearDirty('publish');
      showToast('Đã lưu nội dung đăng tải & SEO.', 'ok');
      await refreshCurrentProjectKeepMedia();
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Lưu thay đổi';
    }
  });
}

// =========================================================================
// RIGHT PREVIEW PANEL (MOUNTED INDEPENDENTLY FROM LEFT PANE)
// =========================================================================
function getThumbBackgroundCandidates(d) {
  const cleanMedia = [];
  if (Array.isArray(d.uncaptionedThumbs) && d.uncaptionedThumbs.length) {
    for (const item of d.uncaptionedThumbs) {
      if (item.thumbUrl) cleanMedia.push({ url: item.thumbUrl, label: item.path || 'Ảnh gốc sạch' });
    }
  } else if (d.uncaptionedThumbUrl) {
    cleanMedia.push({ url: d.uncaptionedThumbUrl, label: 'Ảnh gốc sạch' });
  } else {
    for (const ev of d.events || []) {
      for (const m of ev.previewMedia || []) {
        if (m.thumbUrl) cleanMedia.push({ url: m.thumbUrl, label: m.path });
      }
      if (cleanMedia.length >= 6) break;
    }
  }
  const rendered = [
    ...(d.final16x9 || []).map((f) => ({ url: fileUrl(f, assetCacheVersion), label: f })),
    ...(d.qaAutoPngs || []).slice(0, 6).map((f) => ({ url: fileUrl(f, assetCacheVersion), label: f })),
  ];
  return [...cleanMedia, ...rendered];
}

function renderRightPreviewControlsState() {
  const wrap = document.getElementById('wsPreviewTabsWrap');
  if (!wrap) return;
  wrap.innerHTML = `
    <div class="seg-toggle">
      <button type="button" class="${previewMode === 'video' ? 'active' : ''}" data-preview-mode="video">Video MP4</button>
      <button type="button" class="${previewMode === 'thumb' ? 'active' : ''}" data-preview-mode="thumb">Thumbnail</button>
      <button type="button" class="${previewMode === 'media' ? 'active' : ''}" data-preview-mode="media">Media gốc</button>
    </div>`;
  wrap.querySelectorAll('[data-preview-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      previewMode = btn.dataset.previewMode;
      renderRightPreview();
    });
  });
}

function renderRightPreview() {
  const d = currentDetail;
  const body = document.getElementById('wsPreviewBody');
  if (!d || !body) return;
  renderRightPreviewControlsState();

  const pub = d.publish || { titles: [], thumbnailTexts: [], description: '', hashtags: [] };
  const bgList = getThumbBackgroundCandidates(d);
  if (selectedThumbBgIdx >= bgList.length) selectedThumbBgIdx = 0;
  const activeBg = bgList[selectedThumbBgIdx] || null;
  const activeThumbText = (pub.thumbnailTexts || [])[selectedThumbIdx] || (pub.thumbnailTexts || [])[0] || d.state.config.title || d.id;

  const has16 = Boolean(d.renderMp4);
  const has9 = Boolean(d.render9x16);
  const activeVideoRel = previewAspect === '9:16' && has9 ? d.render9x16 : has16 ? d.renderMp4 : d.render9x16;
  const activeVideoVer =
    previewAspect === '9:16'
      ? d.renderMeta?.mp4_9x16?.mtimeMs || assetCacheVersion
      : d.renderMeta?.mp4?.mtimeMs || assetCacheVersion;
  const isPortraitFrame =
    (previewMode === 'video' && (previewAspect === '9:16' || (!has16 && has9))) ||
    (previewMode === 'thumb' && d.state.config.aspect === '9:16');

  let frameHtml = '';
  let extraHtml = '';

  if (previewMode === 'media') {
    if (selectedPreviewMedia?.url) {
      if (selectedPreviewMedia.type === 'video') {
        frameHtml = `<video id="mediaPreviewPlayer" controls autoplay muted playsinline src="${esc(selectedPreviewMedia.url)}"></video>`;
        extraHtml = `
          <div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mono" style="font-size:11px;color:var(--muted);">${esc(selectedPreviewMedia.path)} <span id="mediaTimeReadout">(0.0s)</span></span>
            ${
              selectedPreviewMedia.segId
                ? `<div class="btn-row">
                    <button type="button" class="btn sm" id="btnSetSegIn">Đặt làm In</button>
                    <button type="button" class="btn sm" id="btnSetSegOut">Đặt làm Out</button>
                  </div>`
                : ''
            }
          </div>`;
      } else {
        frameHtml = `<img style="object-fit:contain;filter:none;" src="${esc(selectedPreviewMedia.url)}" alt="${esc(selectedPreviewMedia.path)}" />`;
        extraHtml = `<div class="mono" style="margin-top:8px;font-size:11px;color:var(--muted);">Đang xem: <strong>${esc(selectedPreviewMedia.path)}</strong> (ảnh)</div>`;
      }
    } else {
      frameHtml = `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:12.5px;padding:16px;text-align:center;">Bấm vào thumbnail bất kỳ ở tab Sự kiện &amp; Index để xem trực tiếp ảnh hoặc video gốc.</div>`;
    }
  } else if (previewMode === 'video') {
    frameHtml = activeVideoRel
      ? `<video id="mainMp4Player" controls src="${fileUrl(activeVideoRel, activeVideoVer)}"></video>`
      : `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:12.5px;padding:16px;text-align:center;">Chưa có file MP4 render. Hãy chạy bước Render khi sẵn sàng.</div>`;
    if (has16 || has9) {
      extraHtml = `
        <div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="seg-toggle">
            <button type="button" class="${previewAspect === '16:9' ? 'active' : ''}" data-pv-aspect="16:9" ${has16 ? '' : 'disabled'}>16:9</button>
            <button type="button" class="${previewAspect === '9:16' ? 'active' : ''}" data-pv-aspect="9:16" ${has9 ? '' : 'disabled'}>9:16</button>
          </div>
          <span class="mono" style="font-size:11px;color:var(--muted);">${esc(activeVideoRel || '')}</span>
        </div>`;
    }
  } else {
    frameHtml = `${activeBg ? `<img id="thumbPreviewBgImg" src="${esc(activeBg.url)}" alt="Ảnh nền thumbnail" />` : ''}<div class="thumb-overlay"><span>${esc(activeThumbText)}</span></div>`;
    extraHtml = `
      <div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
        <div class="btn-row">
          <button type="button" class="btn sm" id="btnPrevThumbBg" ${bgList.length <= 1 ? 'disabled' : ''}>Ảnh trước</button>
          <span class="mono" style="font-size:11px;color:var(--muted);">${bgList.length ? `${selectedThumbBgIdx + 1}/${bgList.length}` : '0/0'}</span>
          <button type="button" class="btn sm" id="btnNextThumbBg" ${bgList.length <= 1 ? 'disabled' : ''}>Ảnh sau</button>
        </div>
        <button type="button" class="btn sm primary" id="btnExportThumbPng" ${activeBg ? '' : 'disabled'}>Tải Thumbnail PNG</button>
      </div>
      ${
        (pub.thumbnailTexts || []).length
          ? `<div class="thumb-chips">
              ${pub.thumbnailTexts
                .map(
                  (t, idx) => `
                <div class="thumb-chip-row">
                  <button type="button" class="thumb-chip-btn ${idx === selectedThumbIdx ? 'active' : ''}" data-thumb-idx="${idx}">${esc(t)}</button>
                  <button type="button" class="btn sm" data-copy="${esc(t)}">Copy</button>
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }`;
  }

  body.innerHTML = `
    <div class="preview-frame ${isPortraitFrame ? 'is-portrait' : ''}">${frameHtml}</div>
    ${extraHtml}
  `;

  bindGenericCopyButtons(body);

  body.querySelectorAll('[data-pv-aspect]').forEach((btn) => {
    btn.addEventListener('click', () => {
      previewAspect = btn.dataset.pvAspect;
      renderRightPreview();
    });
  });

  body.querySelectorAll('[data-thumb-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedThumbIdx = Number(btn.dataset.thumbIdx);
      renderRightPreview();
    });
  });

  document.getElementById('btnPrevThumbBg')?.addEventListener('click', () => {
    if (bgList.length) {
      selectedThumbBgIdx = (selectedThumbBgIdx - 1 + bgList.length) % bgList.length;
      renderRightPreview();
    }
  });
  document.getElementById('btnNextThumbBg')?.addEventListener('click', () => {
    if (bgList.length) {
      selectedThumbBgIdx = (selectedThumbBgIdx + 1) % bgList.length;
      renderRightPreview();
    }
  });
  document.getElementById('btnExportThumbPng')?.addEventListener('click', () => exportThumbnailPng(activeBg?.url, activeThumbText));

  // Video segment In/Out integration
  const mp = document.getElementById('mediaPreviewPlayer');
  if (mp && selectedPreviewMedia?.type === 'video') {
    const readout = document.getElementById('mediaTimeReadout');
    mp.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(selectedPreviewMedia.in) && selectedPreviewMedia.in > 0 && selectedPreviewMedia.in < mp.duration) {
        mp.currentTime = selectedPreviewMedia.in;
      }
    });
    mp.addEventListener('timeupdate', () => {
      if (readout) readout.textContent = `(${mp.currentTime.toFixed(1)}s)`;
    });
    document.getElementById('btnSetSegIn')?.addEventListener('click', () => {
      const card = document.querySelector(`.media-seg-card[data-seg-id="${CSS.escape(selectedPreviewMedia.segId)}"]`);
      const inp = card?.querySelector('.seg-in-edit');
      if (inp) {
        inp.value = Number(mp.currentTime.toFixed(1));
        markDirty('eventIndex');
        validateSegmentTrimCard(card);
        showToast(`Đã đặt In = ${inp.value}s cho ${selectedPreviewMedia.segId}.`, 'ok', 2000);
      }
    });
    document.getElementById('btnSetSegOut')?.addEventListener('click', () => {
      const card = document.querySelector(`.media-seg-card[data-seg-id="${CSS.escape(selectedPreviewMedia.segId)}"]`);
      const inp = card?.querySelector('.seg-out-edit');
      if (inp) {
        inp.value = Number(mp.currentTime.toFixed(1));
        markDirty('eventIndex');
        validateSegmentTrimCard(card);
        showToast(`Đã đặt Out = ${inp.value}s cho ${selectedPreviewMedia.segId}.`, 'ok', 2000);
      }
    });
  }
}

async function exportThumbnailPng(imgUrl, headline) {
  if (!imgUrl) return;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = imgUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    const scale = Math.max(1280 / img.width, 720 / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, (1280 - w) / 2, (720 - h) / 2, w, h);

    const grad = ctx.createLinearGradient(0, 260, 0, 720);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.88)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1280, 720);

    ctx.font = '800 54px "Montserrat", "Be Vietnam Pro", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fde047';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 14;
    const words = String(headline || '').split(/\s+/);
    const lines = [];
    let cur = '';
    for (const word of words) {
      const test = cur ? `${cur} ${word}` : word;
      if (ctx.measureText(test).width > 1120 && cur) {
        lines.push(cur);
        cur = word;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
    const startY = 660 - (lines.length - 1) * 64;
    lines.forEach((line, idx) => ctx.fillText(line, 640, startY + idx * 64));

    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `${currentId || 'vlog'}-thumbnail.png`;
    a.click();
    showToast('Đã xuất Thumbnail PNG 1280x720.', 'ok');
  } catch {
    showToast('Không thể xuất PNG từ ảnh này.', 'err');
  }
}

function renderRightPipeline() {
  const d = currentDetail;
  const el = document.getElementById('wsRightPipeline');
  if (!d || !el) return;
  const isBusy = Boolean(activeJobId);
  const doneSet = new Set(d.state.completedStages || []);
  const nextStage = d.stages.find((s) => !doneSet.has(s)) || null;
  const runAllLabel = nextStage ? `Chạy toàn luồng (gợi ý tiếp: ${esc(nextStage)})` : 'Chạy lại toàn luồng (7/7 xong)';

  el.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
      <strong style="font-size:12.5px;color:var(--vu-blue-900);">Điều khiển Pipeline</strong>
      <span class="badge ${d.hasBgm ? 'ok' : 'muted'}">${d.hasBgm ? 'Có nhạc nền BGM' : 'Chưa có BGM'}</span>
    </div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
      <label class="check-row" style="font-size:11.5px;" title="Bỏ qua các cổng duyệt thủ công khi chạy toàn luồng">
        <input type="checkbox" id="chkAutoApprove" ${autoApprovePref ? 'checked' : ''} />
        <span>Tự duyệt gate</span>
      </label>
      <label class="check-row" style="font-size:11.5px;">
        <input type="checkbox" id="chkUseBgm" ${useBgmPref ? 'checked' : ''} />
        <span>Dùng nhạc nền (BGM)</span>
      </label>
    </div>
    ${autoApprovePref ? '<div class="info-banner warn" style="margin-bottom:8px;font-size:11.5px;"><span>Chế độ Tự duyệt gate đang bật: pipeline sẽ tự qua các bước duyệt.</span></div>' : ''}
    <div class="pipeline-controls">
      <div class="btn-row">
        <button type="button" class="btn sm primary full-width" id="btnRunAll" ${isBusy ? 'disabled' : ''}>${runAllLabel}</button>
      </div>
      <div class="pipeline-stage-grid">
        <button type="button" class="btn sm" data-run-stage="edit" ${isBusy ? 'disabled' : ''}>Edit + Verify</button>
        <button type="button" class="btn sm" data-run-stage="render" data-aspect="16:9" ${isBusy ? 'disabled' : ''}>Render 16:9</button>
        <button type="button" class="btn sm" data-run-stage="render" data-aspect="9:16" ${isBusy ? 'disabled' : ''}>Render 9:16</button>
        <button type="button" class="btn sm" data-run-stage="deliver" ${isBusy ? 'disabled' : ''}>Deliver</button>
      </div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px;">
      <span class="side-label">Nhật ký chạy</span>
      <div class="btn-row">
        <button type="button" class="btn sm" id="btnCopyJobLog">Copy log</button>
        <button type="button" class="btn sm" id="btnToggleLogExpand">${jobLogExpanded ? 'Thu gọn' : 'Mở rộng'}</button>
      </div>
    </div>
    <pre class="log ${jobLogExpanded ? 'expanded' : ''}" id="jobLog">${esc(lastJobState?.projectId === currentId ? lastJobState.log : 'Sẵn sàng. Bấm "Chạy toàn luồng" hoặc chọn bước trên thanh Stepper.')}</pre>
  `;

  document.getElementById('chkAutoApprove')?.addEventListener('change', (e) => {
    autoApprovePref = e.target.checked;
    localStorage.setItem('vlog-studio-auto-approve', autoApprovePref ? '1' : '0');
    renderRightPipeline();
  });
  document.getElementById('chkUseBgm')?.addEventListener('change', (e) => {
    useBgmPref = e.target.checked;
    localStorage.setItem('vlog-studio-use-bgm', useBgmPref ? '1' : '0');
  });
  document.getElementById('btnRunAll')?.addEventListener('click', () => runFullPipeline(autoApprovePref));
  el.querySelectorAll('[data-run-stage]').forEach((btn) => {
    btn.addEventListener('click', () => runStage(btn.dataset.runStage, btn.dataset.aspect || d.state.config.aspect || '16:9'));
  });
  document.getElementById('btnCopyJobLog')?.addEventListener('click', (e) => {
    const text = document.getElementById('jobLog')?.textContent || '';
    copyText(text, e.target);
  });
  document.getElementById('btnToggleLogExpand')?.addEventListener('click', () => {
    jobLogExpanded = !jobLogExpanded;
    document.getElementById('jobLog')?.classList.toggle('expanded', jobLogExpanded);
    const btn = document.getElementById('btnToggleLogExpand');
    if (btn) btn.textContent = jobLogExpanded ? 'Thu gọn' : 'Mở rộng';
  });
}

// =========================================================================
// NEW PROJECT / CHALLENGE MODAL
// =========================================================================
let lastScanResult = null;
let lastParsedBrief = null;

function resetNewProjectModal() {
  const form = document.getElementById('newProjectForm');
  form?.reset();
  const parsedBox = document.getElementById('newChallengeParsed');
  if (parsedBox) {
    parsedBox.style.display = 'none';
    parsedBox.className = 'scan-result';
    parsedBox.innerHTML = '';
  }
  const errEl = document.getElementById('newProjectError');
  if (errEl) errEl.textContent = '';
  document.getElementById('newIdInput')?.classList.remove('is-invalid');
  document.getElementById('newTargetInput')?.classList.remove('is-invalid');
  lastParsedBrief = null;
  lastScanResult = null;
  const defaultStyle = stylePresets[0]?.id || 'vlog-vui-ve';
  bindNewStylePicker(defaultStyle);
  const voiceHint = document.getElementById('newVoiceHint');
  if (voiceHint) {
    voiceHint.textContent = citOnline ? `${citVoicesList.length} giọng sẵn sàng` : 'CIT đang offline - có thể chọn giọng sau';
  }
}

function openNewProjectModal() {
  const dlg = document.getElementById('newProjectDialog');
  resetNewProjectModal();
  dlg.showModal();
  document.getElementById('newTitleInput')?.focus();
  scanSourceFolder();
}

async function closeNewProjectModalWithGuard() {
  const dlg = document.getElementById('newProjectDialog');
  const hasDraft = Boolean(
    document.getElementById('newTitleInput')?.value.trim() ||
      document.getElementById('newChallengeBrief')?.value.trim() ||
      document.getElementById('newIdeaInput')?.value.trim()
  );
  if (hasDraft) {
    const ok = await confirmModal({
      title: 'Đóng hộp thoại tạo dự án',
      message: 'Bạn đã nhập nội dung dự án mới. Bạn muốn hủy và xóa dữ liệu vừa nhập?',
      okLabel: 'Đóng & Xóa nháp',
      okClass: 'danger',
      cancelLabel: 'Tiếp tục nhập',
    });
    if (ok !== 'ok') return;
  }
  dlg.close();
}

async function scanSourceFolder() {
  const input = document.getElementById('newSourceInput');
  const out = document.getElementById('scanResult');
  if (!input || !out) return;
  out.className = 'scan-result';
  out.textContent = 'Đang quét thư mục...';
  try {
    const res = await api('/api/media/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: input.value.trim() || '.' }),
    });
    lastScanResult = res;
    if (res.ok && res.total > 0) {
      const folderName = String(res.sourceRoot || '').split(/[\\/]/).filter(Boolean).pop() || res.sourceRoot;
      out.className = 'scan-result ok';
      out.textContent = `Hợp lệ (${folderName}): ${res.videos} video · ${res.images} ảnh (${res.total} file) tại ${res.sourceRoot}${res.hasExistingIndex ? ' · Có sẵn index' : ' · Sẽ tự auto-index'}`;
    } else if (res.ok && res.total === 0) {
      out.className = 'scan-result warn';
      out.textContent = `Cảnh báo: Thư mục ${res.sourceRoot} có 0 video và 0 ảnh. Hãy kiểm tra lại đường dẫn.`;
    } else {
      out.className = 'scan-result err';
      out.textContent = res.error || 'Không tìm thấy thư mục.';
    }
  } catch (e) {
    lastScanResult = null;
    out.className = 'scan-result err';
    out.textContent = e.message;
  }
}

// =========================================================================
// STATIC BINDINGS & BOOT
// =========================================================================
document.getElementById('btnOpenNew')?.addEventListener('click', () => {
  setSidebarOpen(false);
  openNewProjectModal();
});
document.getElementById('btnNavDashboard')?.addEventListener('click', () => {
  setSidebarOpen(false);
  openDashboardView();
});
document.getElementById('btnNavSystem')?.addEventListener('click', () => {
  setSidebarOpen(false);
  openSystemView();
});
document.getElementById('btnToggleTheme')?.addEventListener('click', toggleTheme);
document.getElementById('btnToggleThemeMobile')?.addEventListener('click', toggleTheme);
document.getElementById('btnToggleSidebar')?.addEventListener('click', () => setSidebarOpen(true));
document.getElementById('btnCloseSidebar')?.addEventListener('click', () => setSidebarOpen(false));
document.getElementById('sidebarBackdrop')?.addEventListener('click', () => setSidebarOpen(false));

document.getElementById('projSearchInput')?.addEventListener('input', (e) => {
  sidebarSearchQuery = e.target.value;
  renderSidebarProjects(projectsCache);
});

document.getElementById('btnParseNewChallenge')?.addEventListener('click', async () => {
  const rawBrief = document.getElementById('newChallengeBrief')?.value || '';
  const box = document.getElementById('newChallengeParsed');
  const btn = document.getElementById('btnParseNewChallenge');
  if (!rawBrief.trim()) {
    if (box) {
      box.style.display = 'block';
      box.className = 'scan-result warn';
      box.textContent = 'Hãy dán nội dung đề bài từ BTC vào ô phía trên trước khi phân tích.';
    }
    document.getElementById('newChallengeBrief')?.focus();
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Đang phân tích...';
  try {
    const { parsed } = await api('/api/challenge/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawBrief }),
    });
    lastParsedBrief = parsed;
    const titleEl = document.getElementById('newTitleInput');
    if (titleEl && !titleEl.value.trim() && parsed.title) titleEl.value = parsed.title;
    if (box) {
      box.style.display = 'block';
      box.className = 'scan-result ok';
      box.innerHTML = `
        <div><strong>Đã tách:</strong> Deadline: ${esc(parsed.deadline || '-')} · Hình thức: ${esc(parsed.format || '-')} · ${parsed.requiredHashtags.length} hashtag · ${parsed.resourceLinks.length} link</div>
        ${parsed.objectives?.length ? `<div style="margin-top:3px;">Mục tiêu: ${esc(parsed.objectives.join(' · '))}</div>` : ''}
        ${parsed.angles?.length ? `<div style="margin-top:3px;">Góc kể: ${esc(parsed.angles.join(' · '))}</div>` : ''}
        ${parsed.mandatoryComment ? `<div style="margin-top:3px;">Comment CTA: ${esc(parsed.mandatoryComment)}</div>` : ''}
        <div style="margin-top:6px;"><button type="button" class="btn sm" id="btnInsertParsedToIdea">Chèn mục tiêu &amp; góc kể vào Ý tưởng</button></div>`;
      document.getElementById('btnInsertParsedToIdea')?.addEventListener('click', () => {
        const ideaEl = document.getElementById('newIdeaInput');
        if (!ideaEl) return;
        const snippet = [
          parsed.objectives?.length ? `Mục tiêu: ${parsed.objectives.join('; ')}` : '',
          parsed.angles?.length ? `Góc kể: ${parsed.angles.join('; ')}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        ideaEl.value = ideaEl.value.trim() ? `${ideaEl.value.trim()}\n${snippet}` : snippet;
        showToast('Đã chèn mục tiêu & góc kể vào ô Ý tưởng.', 'ok', 2200);
      });
    }
  } catch (e) {
    if (box) {
      box.style.display = 'block';
      box.className = 'scan-result err';
      box.textContent = `Lỗi phân tích đề bài: ${e.message}`;
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'Phân tích đề bài';
  }
});

document.getElementById('btnCloseNew')?.addEventListener('click', closeNewProjectModalWithGuard);
document.getElementById('btnCancelNew')?.addEventListener('click', closeNewProjectModalWithGuard);
document.getElementById('newProjectDialog')?.addEventListener('click', (e) => {
  if (e.target === e.currentTarget) closeNewProjectModalWithGuard();
});
document.getElementById('btnScanMedia')?.addEventListener('click', scanSourceFolder);
document.getElementById('btnBrowseMedia')?.addEventListener('click', () => {
  const panel = document.getElementById('browseFolderPanel');
  if (!panel) return;
  if (panel.style.display !== 'none') {
    panel.style.display = 'none';
    return;
  }
  loadBrowseFolders(document.getElementById('newSourceInput')?.value.trim() || '.');
});

async function loadBrowseFolders(dir) {
  const panel = document.getElementById('browseFolderPanel');
  if (!panel) return;
  panel.style.display = 'flex';
  panel.textContent = 'Đang duyệt thư mục...';
  try {
    const res = await api(`/api/media/browse?dir=${encodeURIComponent(dir || '.')}`);
    const folders = res.folders || [];
    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="mono" style="font-size:11px;">Đang xem: <strong>${esc(res.current || dir)}</strong></span>
        <div class="btn-row">
          ${res.parent ? `<button type="button" class="btn sm" data-browse-dir="${esc(res.parent)}">Lên thư mục cha</button>` : ''}
          <button type="button" class="btn sm primary" data-pick-dir="${esc(res.current)}">Chọn thư mục này (${res.scan?.total ?? 0} file)</button>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        ${folders
          .slice(0, 20)
          .map(
            (f) => `<button type="button" class="btn sm" data-browse-dir="${esc(f.path)}">${esc(f.name)} (${f.total} file)</button>`
          )
          .join('') || '<span class="muted">Không có thư mục con.</span>'}
      </div>`;
    panel.querySelectorAll('[data-browse-dir]').forEach((b) => {
      b.addEventListener('click', () => loadBrowseFolders(b.dataset.browseDir));
    });
    panel.querySelectorAll('[data-pick-dir]').forEach((b) => {
      b.addEventListener('click', () => {
        const inp = document.getElementById('newSourceInput');
        if (inp) inp.value = b.dataset.pickDir;
        panel.style.display = 'none';
        scanSourceFolder();
      });
    });
  } catch (e) {
    panel.textContent = `Không duyệt được thư mục: ${e.message}`;
  }
}

document.getElementById('newProjectForm')?.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const errEl = document.getElementById('newProjectError');
  const submitBtn = document.getElementById('btnSubmitNew');
  errEl.textContent = '';

  const titleVal = f.title.value.trim();
  const idVal = f.id.value.trim();
  const targetVal = f.target.value.trim() || '5m';
  const idInput = document.getElementById('newIdInput');
  const targetInput = document.getElementById('newTargetInput');
  idInput?.classList.remove('is-invalid');
  targetInput?.classList.remove('is-invalid');

  if (!titleVal) {
    errEl.textContent = 'Vui lòng nhập tên dự án.';
    document.getElementById('newTitleInput')?.focus();
    return;
  }
  if (idVal && !/^[a-zA-Z0-9_-]+$/.test(idVal)) {
    errEl.textContent = 'Mã thư mục chỉ được chứa chữ không dấu, số, - và _.';
    idInput?.classList.add('is-invalid');
    idInput?.focus();
    return;
  }
  if (idVal && projectsCache.some((p) => p.id === idVal)) {
    errEl.textContent = `Mã dự án "${idVal}" đã tồn tại.`;
    idInput?.classList.add('is-invalid');
    idInput?.focus();
    return;
  }
  if (!/^\d+(\.\d+)?[ms]$/.test(targetVal)) {
    errEl.textContent = 'Thời lượng mục tiêu phải có dạng VD: 5m, 3.5m hoặc 90s.';
    targetInput?.classList.add('is-invalid');
    targetInput?.focus();
    return;
  }
  if (lastScanResult && lastScanResult.ok && lastScanResult.total === 0) {
    const proceedEmpty = await confirmModal({
      title: 'Thư mục nguồn trống',
      message: 'Thư mục bạn chọn hiện có 0 video và 0 ảnh. Bạn vẫn muốn tạo dự án trống?',
      okLabel: 'Vẫn tạo dự án',
    });
    if (proceedEmpty !== 'ok') return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Đang tạo...';
  try {
    const res = await api('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: titleVal,
        id: idVal || undefined,
        source: f.source.value.trim() || '.',
        idea: f.idea.value.trim(),
        challengeBrief: f.challengeBrief?.value?.trim() || '',
        style: f.style.value || 'vlog-vui-ve',
        voice: f.voice.value || '',
        aspect: f.aspect.value || '16:9',
        target: targetVal,
      }),
    });
    const autoStart = Boolean(f.autoStart?.checked);
    document.getElementById('newProjectDialog').close();
    resetNewProjectModal();
    showToast(`Đã tạo dự án "${titleVal}".`, 'ok');
    await selectProject(res.id, { forceFullRender: true });
    if (autoStart) {
      runFullPipeline(false, { until: 'index' });
    }
  } catch (e) {
    errEl.textContent = e.message;
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Tạo dự án';
  }
});

window.addEventListener('hashchange', () => {
  const parsed = parseUrlHash();
  if (!parsed) return;
  if (parsed.view === 'dashboard' && currentView !== 'dashboard') openDashboardView();
  else if (parsed.view === 'system' && currentView !== 'system') openSystemView();
  else if (parsed.view === 'project' && (parsed.id !== currentId || parsed.tab !== currentTab || currentView !== 'project')) {
    selectProject(parsed.id, { tab: parsed.tab });
  }
});

initLightboxControls();
Promise.all([loadStyles(), loadCit()]).then(() => loadProjects({ useHash: true }));
