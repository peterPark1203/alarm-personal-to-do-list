// 2026-12-12 15:16:23

// ── Constants ───────────────────────────────────────────
const REPEAT      = { none:'반복 없음', daily:'매일', weekly:'매주', weekday:'평일', monthly:'매월' };
const REPEAT_ICON = { none:'', daily:'🔄', weekly:'📅', weekday:'💼', monthly:'🗓️' };

// loadTodos()가 초기화 시점에 참조하므로 반드시 상단에 선언
const SEED_KEY  = 'alarm-todo-seed';
const TOK_KEY   = 'alarm-todo-token';
const META_KEY  = 'alarm-todo-meta';

// 내보내기 메타 — 서버와 함께 동기화되어 기기 간 같은 시트를 쓴다
let exportMeta = (() => {
  try { return JSON.parse(localStorage.getItem(META_KEY)) || {}; } catch (e) { return {}; }
})();

// ── State ───────────────────────────────────────────────
let activeTab   = 'today';
let currentRep  = 'none';
let alarmTodoId = null;
let detailId    = null;
let editingId   = null;   // 수정 중인 항목 (null이면 새로 추가)
let todos       = loadTodos();

// ── PWA install ──────────────────────────────────────────
let deferredInstallPrompt = null;

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById('install-btn').style.display = '';
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  document.getElementById('install-btn').style.display = 'none';
  closeInstallModal();
});

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    navigator.standalone === true;
}

function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
}

function showInstallModal() {
  const overlay = document.getElementById('im-overlay');
  const panel   = document.getElementById('im-panel');
  overlay.classList.add('open');
  panel.classList.add('open');
  showInstallTab(isIOS() ? 'ios' : 'android');
}

function closeInstallModal() {
  document.getElementById('im-overlay').classList.remove('open');
  document.getElementById('im-panel').classList.remove('open');
}

function showInstallTab(tab) {
  document.getElementById('itab-ios').classList.toggle('active', tab === 'ios');
  document.getElementById('itab-android').classList.toggle('active', tab === 'android');
  document.getElementById('im-ios').hidden    = tab !== 'ios';
  document.getElementById('im-android').hidden = tab !== 'android';

  if (tab === 'android') {
    const btn  = document.getElementById('im-install-btn');
    const note = document.getElementById('im-install-note');
    if (deferredInstallPrompt) {
      btn.disabled = false;
      note.hidden  = true;
    } else {
      btn.disabled = true;
      note.hidden  = false;
    }
  }
}

function triggerAndroidInstall() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  deferredInstallPrompt.userChoice.then(() => {
    deferredInstallPrompt = null;
    closeInstallModal();
  });
}

// Hide install button if already running as PWA
if (isStandalone()) {
  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('install-btn');
    if (btn) btn.style.display = 'none';
  });
}

// ── Service worker registration ───────────────────────────
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  // 새 워커가 제어권을 잡으면 1회 새로고침해 최신 CSS/JS 적용
  let swReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swReloaded) return;
    swReloaded = true;
    location.reload();
  });
}

// ── 음성 입력 ─────────────────────────────────────────────
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null;
let listening = false;

function voiceSupported() { return !!SpeechRec; }

function toggleVoice() {
  if (listening) { stopVoice(); return; }
  startVoice();
}

function startVoice() {
  if (!voiceSupported()) {
    showVoiceBox('err', '지원하지 않음', '이 브라우저는 음성 입력을 지원하지 않아요. Chrome이나 Safari를 사용해주세요.');
    return;
  }

  recog = new SpeechRec();
  recog.lang = 'ko-KR';
  recog.continuous = false;
  recog.interimResults = true;
  recog.maxAlternatives = 1;

  recog.onstart = () => {
    listening = true;
    document.getElementById('mic-btn').classList.add('rec');
    showVoiceBox('', '듣고 있어요…', '말씀해주세요');
  };

  recog.onresult = e => {
    let txt = '';
    for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript;
    txt = txt.trim();
    if (!txt) return;

    const final = e.results[e.results.length - 1].isFinal;
    if (final) applyVoiceText(txt);
    else       showVoiceBox('', '듣고 있어요…', txt);
  };

  recog.onerror = ev => {
    listening = false;
    document.getElementById('mic-btn').classList.remove('rec');
    const msg = {
      'not-allowed':      '마이크 권한이 필요해요. 브라우저 주소창의 자물쇠 아이콘에서 허용해주세요.',
      'service-not-allowed': '마이크 권한이 차단되어 있어요.',
      'no-speech':        '소리가 들리지 않았어요. 다시 시도해주세요.',
      'audio-capture':    '마이크를 찾을 수 없어요.',
      'network':          '네트워크 오류로 음성 인식에 실패했어요.',
    }[ev.error] || '음성 인식에 실패했어요. 다시 시도해주세요.';
    showVoiceBox('err', '인식 실패', msg);
  };

  recog.onend = () => {
    listening = false;
    document.getElementById('mic-btn').classList.remove('rec');
  };

  try { recog.start(); }
  catch (e) { showVoiceBox('err', '시작 실패', '잠시 후 다시 시도해주세요.'); }
}

function stopVoice() {
  if (recog) { try { recog.stop(); } catch (e) {} }
  listening = false;
  document.getElementById('mic-btn').classList.remove('rec');
}

function showVoiceBox(state, label, text, parsedHtml) {
  const box = document.getElementById('voice-box');
  box.hidden = false;
  box.className = 'voice-box' + (state ? ' ' + state : '');
  document.getElementById('vb-label').textContent = label;
  const t = document.getElementById('vb-text');
  t.textContent = text;
  t.className = 'vb-text';

  let p = box.querySelector('.vb-parsed');
  if (parsedHtml) {
    if (!p) { p = document.createElement('div'); p.className = 'vb-parsed'; box.appendChild(p); }
    p.innerHTML = parsedHtml;
  } else if (p) p.remove();
}

// 음성 텍스트 → 제목 / 알람시간 / 반복 자동 채우기
function applyVoiceText(raw) {
  const rep   = parseRepeat(raw);
  const when  = parseKoreanDateTime(raw);
  const title = stripTimeWords(raw) || raw;

  document.getElementById('f-title').value = title;
  document.getElementById('f-time').value  = toLocalInput(when.date);

  currentRep = rep;
  document.querySelectorAll('.rep-chip').forEach(c => c.classList.toggle('sel', c.dataset.rep === rep));
  checkSaveBtn();

  const chips =
    `<span>⏰ ${fmtDateTime(toLocalInput(when.date))}</span>` +
    (rep !== 'none' ? `<span>${REPEAT_ICON[rep]} ${REPEAT[rep]}</span>` : '') +
    (when.explicit ? '' : '<span>시간 미지정 → 1시간 뒤</span>');

  showVoiceBox('done', '인식 완료', `“${raw}”`, chips);
}

function toLocalInput(d) {
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function parseRepeat(t) {
  if (/매일|날마다|하루에\s*한\s*번/.test(t)) return 'daily';
  if (/평일|주중/.test(t))                    return 'weekday';
  if (/매주|주마다/.test(t))                  return 'weekly';
  if (/매월|매달|달마다/.test(t))             return 'monthly';
  return 'none';
}

const KO_NUM = { 한:1, 두:2, 세:3, 네:4, 다섯:5, 여섯:6, 일곱:7, 여덟:8, 아홉:9, 열:10, 열한:11, 열두:12 };

function parseKoreanDateTime(text) {
  const now = new Date();
  let d = new Date(now);
  let explicit = false;

  // 상대 시간: "30분 후", "2시간 뒤"
  let m = text.match(/(\d+)\s*분\s*(뒤|후|있다가)/);
  if (m) return { date: new Date(now.getTime() + +m[1] * 60000), explicit: true };
  m = text.match(/(\d+)\s*시간\s*(뒤|후|있다가)/);
  if (m) return { date: new Date(now.getTime() + +m[1] * 3600000), explicit: true };

  // 날짜
  if (/모레|내일모레/.test(text))      d.setDate(d.getDate() + 2);
  else if (/내일|낼/.test(text))        d.setDate(d.getDate() + 1);

  // 시각: "오후 3시 30분", "저녁 일곱시", "아침 8시 반"
  const koNumPat = Object.keys(KO_NUM).join('|');
  m = text.match(new RegExp(
    `(오전|오후|아침|점심|저녁|밤|새벽)?\\s*(\\d{1,2}|${koNumPat})\\s*시(?!간)\\s*(?:(\\d{1,2})\\s*분)?\\s*(반)?`
  ));

  if (m) {
    const period = m[1] || '';
    let h = KO_NUM[m[2]] !== undefined ? KO_NUM[m[2]] : +m[2];
    let min = m[3] ? +m[3] : (m[4] ? 30 : 0);

    if (/오후|저녁|밤/.test(period) && h < 12) h += 12;
    else if (/점심/.test(period) && h < 12 && h !== 12) h += 12;
    else if (/새벽|아침|오전/.test(period) && h === 12) h = 0;
    else if (!period) {
      // 기간 미지정 + 오늘 + 이미 지난 오전 시각이면 오후로 해석
      const cand = new Date(d); cand.setHours(h, min, 0, 0);
      if (h < 12 && cand < now) h += 12;
    }
    if (h > 23) h = 23;

    d.setHours(h, min, 0, 0);
    // 오늘인데 이미 지났으면 내일로
    if (d < now && !/내일|모레|낼/.test(text)) d.setDate(d.getDate() + 1);
    explicit = true;
  } else {
    // 시각 미지정 → 1시간 뒤 정각
    d = new Date(now.getTime() + 3600000);
    d.setMinutes(0, 0, 0);
  }

  return { date: d, explicit };
}

function stripTimeWords(text) {
  const koNumPat = Object.keys(KO_NUM).join('|');
  return text
    // 상대 시간을 먼저 제거 ("2시간 뒤"의 "2시"가 먼저 잘리지 않도록)
    .replace(/\d+\s*(분|시간)\s*(뒤|후|있다가)/g, ' ')
    .replace(new RegExp(`(오전|오후|아침|점심|저녁|밤|새벽)?\\s*(\\d{1,2}|${koNumPat})\\s*시(?!간)\\s*(\\d{1,2}\\s*분)?\\s*(반)?`, 'g'), ' ')
    .replace(/(오늘|내일모레|내일|낼|모레)/g, ' ')
    .replace(/(매일|날마다|평일|주중|매주|주마다|매월|매달|달마다)/g, ' ')
    .replace(/\s*(에|에다가|까지|마다)\s+/g, ' ')
    .replace(/^\s*(에|를|을|,)\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 음성 버튼으로 시트 열기
function openSheetWithVoice() {
  openSheet();
  setTimeout(startVoice, 420);
}

// ── 계정 & 동기화 ────────────────────────────────────────
let account    = null;
let syncTimer  = null;
let clientId   = null;
let syncing    = false;   // 요청 진행 중 (중복 전송 방지)
let syncAgain  = false;   // 진행 중에 들어온 변경 → 끝나고 한 번 더
let lastSyncAt = 0;

const SYNC_INTERVAL = 60_000;   // 주기 동기화
const SYNC_DEBOUNCE = 1200;     // 변경 후 묶어서 전송

function setSyncDot(state) {
  const d = document.getElementById('sync-dot');
  if (!d) return;
  d.hidden = !account;
  d.className = 'sync-dot' + (state ? ' ' + state : '');
}

async function initAuth() {
  try {
    const cfg = await fetch('/api/config', { cache: 'no-store' }).then(r => r.json());
    clientId = cfg.clientId;
  } catch (e) { return; }
  if (!clientId) return;   // 아직 클라이언트 ID 미설정 → 로그인 UI 숨김

  // 서버 세션 쿠키로 복원 (구글 토큰과 달리 90일 유지)
  try {
    const r = await fetch('/api/session', { credentials: 'same-origin', cache: 'no-store' });
    if (r.ok) {
      const { user } = await r.json();
      showAccount(user);
      await syncNow();
      setTimeout(autoExportIfDue, 1500);   // 동기화로 메타를 받은 뒤 확인
    }
  } catch (e) {}

  waitForGsi(() => {
    google.accounts.id.initialize({
      client_id: clientId,
      callback: onGoogleCredential,
      auto_select: true,
      cancel_on_tap_outside: false,
    });
    if (!account) renderGoogleButton();
  });
}

function waitForGsi(fn, tries = 0) {
  if (window.google?.accounts?.id) return fn();
  if (tries > 60) return;
  setTimeout(() => waitForGsi(fn, tries + 1), 250);
}

function renderGoogleButton() {
  const slot = document.getElementById('gbtn');
  if (!slot || account) return;
  slot.innerHTML = '';
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  google.accounts.id.renderButton(slot, {
    type: innerWidth < 640 ? 'icon' : 'standard',
    theme: dark ? 'filled_black' : 'outline',
    size: 'medium',
    shape: 'pill',
    text: 'signin',
  });
}

async function onGoogleCredential(res) {
  setSyncDot('syncing');
  // 구글 토큰은 여기서 한 번만 사용 — 서버가 장기 세션 쿠키로 교환해준다
  try {
    const r = await fetch('/api/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credential: res.credential }),
    });
    if (!r.ok) { setSyncDot('err'); return; }
    const { user } = await r.json();
    showAccount(user);
    await syncNow(true);
  } catch (e) {
    setSyncDot('err');
  }
}

function showAccount(u) {
  account = u;
  document.getElementById('gbtn').innerHTML = '';
  const btn = document.getElementById('acct-btn');
  btn.hidden = false;
  document.getElementById('acct-img').src   = u.picture || '';
  document.getElementById('acct-name').textContent  = u.name || u.email || '';
  document.getElementById('acct-email').textContent = u.email || '';
  setSyncDot('ok');
}

function toggleAcctMenu() {
  const m = document.getElementById('acct-menu');
  m.hidden = !m.hidden;
}
document.addEventListener('click', e => {
  const m = document.getElementById('acct-menu');
  if (!m || m.hidden) return;
  if (!e.target.closest('#acct-menu') && !e.target.closest('#acct-btn')) m.hidden = true;
});

async function signOut() {
  try { google.accounts.id.disableAutoSelect(); } catch (e) {}
  try { await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin' }); } catch (e) {}
  localStorage.removeItem(TOK_KEY);
  handleSignedOut();
}

// 손대지 않은 샘플 데이터는 계정에 올리지 않는다
function pushPayload() {
  const seeded = localStorage.getItem(SEED_KEY) === '1';
  return JSON.stringify({ todos: seeded ? [] : todos, meta: exportMeta });
}

function persistMeta() {
  try { localStorage.setItem(META_KEY, JSON.stringify(exportMeta)); } catch (e) {}
}

// 서버와 양방향 동기화 (서버가 병합 후 최종본을 돌려줌)
async function syncNow() {
  if (!account) return;
  if (syncing) { syncAgain = true; return; }   // 진행 중이면 끝난 뒤 한 번 더

  syncing = true;
  clearTimeout(syncTimer);
  syncTimer = null;
  setSyncDot('syncing');

  try {
    const res = await fetch('/api/todos', {
      method: 'PUT',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: pushPayload(),
    });

    if (res.status === 401) { handleSignedOut(); return; }
    if (!res.ok) throw new Error('sync ' + res.status);

    const data = await res.json();
    if (data.user) showAccount(data.user);

    // 서버가 병합한 최종본을 로컬에 반영
    todos = data.todos;
    if (data.meta) { exportMeta = { ...exportMeta, ...data.meta }; persistMeta(); }
    localStorage.removeItem(SEED_KEY);
    persistLocal();
    render();
    lastSyncAt = Date.now();
    setSyncDot('ok');
    updateSyncLabel();
  } catch (e) {
    setSyncDot('err');
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; syncNow(); }
  }
}

// 디바운스 대기 중인 변경을 즉시 전송 (탭 종료/앱 전환 직전)
// keepalive 로 페이지가 사라져도 요청이 끝까지 간다
function flushSync() {
  if (!account || !syncTimer) return;
  clearTimeout(syncTimer);
  syncTimer = null;
  try {
    fetch('/api/todos', {
      method: 'PUT',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'content-type': 'application/json' },
      body: pushPayload(),
    }).catch(() => {});
  } catch (e) {}
}

function updateSyncLabel() {
  const el = document.getElementById('acct-sync-at');
  if (!el) return;
  el.textContent = lastSyncAt
    ? '마지막 동기화 ' + new Date(lastSyncAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
    : '';
}

function handleSignedOut() {
  account = null;
  document.getElementById('acct-btn').hidden = true;
  document.getElementById('acct-menu').hidden = true;
  document.getElementById('sync-dot').hidden = true;
  renderGoogleButton();
}

function queueSync() {
  if (!account) return;
  clearTimeout(syncTimer);
  setSyncDot('syncing');
  syncTimer = setTimeout(syncNow, SYNC_DEBOUNCE);
}

// 주기 동기화 — 화면이 보일 때만 돌려 배터리/데이터 낭비를 줄인다
setInterval(() => {
  if (account && !document.hidden) syncNow();
}, SYNC_INTERVAL);

// 다른 기기 변경사항 가져오기 — 모바일은 focus가 안 올 때가 많아
// visibilitychange / pageshow 까지 함께 건다
addEventListener('focus',  () => { if (account) syncNow(); });
addEventListener('online', () => { if (account) syncNow(); });
addEventListener('pageshow', () => { if (account) syncNow(); });

// 탭을 닫거나 앱을 전환할 때 대기 중인 변경을 흘리지 않도록 즉시 전송
addEventListener('pagehide', flushSync);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushSync();
  else if (account)    syncNow();
});

// ── 주간 구글 시트 내보내기 ────────────────────────────────
// drive.file 범위만 사용 — 이 앱이 만든 시트에만 접근하므로 구글 심사가 필요 없다
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
let tokenClient = null;
let exporting   = false;

// ISO 주차: 목요일이 속한 해를 기준으로 한다
function isoWeekKey(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

// 해당 주차의 월요일 00:00 ~ 일요일 24:00
function weekRange(key) {
  const [y, w] = key.split('-W').map(Number);
  const jan4 = new Date(y, 0, 4);
  const mon = new Date(jan4);
  mon.setDate(jan4.getDate() - ((jan4.getDay() || 7) - 1) + (w - 1) * 7);
  mon.setHours(0, 0, 0, 0);
  const end = new Date(mon);
  end.setDate(mon.getDate() + 7);
  return { start: mon, end };
}

function prevWeekKey(key) {
  const { start } = weekRange(key);
  start.setDate(start.getDate() - 7);
  return isoWeekKey(start);
}

// 아직 내보내지 않은 주차들 (지난 주까지, 최대 12주)
function pendingWeeks() {
  const thisWeek = isoWeekKey(new Date());
  let cursor = prevWeekKey(thisWeek);          // 이번 주는 아직 안 끝났으므로 제외
  const last = exportMeta.lastExportedWeek;
  const out = [];
  while (cursor > (last || '') && out.length < 12) {
    out.unshift(cursor);
    cursor = prevWeekKey(cursor);
  }
  return out;
}

function weekRows(key) {
  const { start, end } = weekRange(key);
  const rows = activeTodos()
    .filter(t => {
      if (!t.alarmTime) return false;
      const d = new Date(t.alarmTime);
      return d >= start && d < end;
    })
    .sort((a, b) => a.alarmTime.localeCompare(b.alarmTime))
    .map(t => {
      const d = new Date(t.alarmTime);
      return [
        t.alarmTime.slice(0, 10),
        ['일','월','화','수','목','금','토'][d.getDay()],
        fmtTime(t.alarmTime),
        t.title || '',
        t.memo || '',
        REPEAT[t.repeat] || '반복 없음',
        t.done ? '완료' : '미완료',
      ];
    });
  return rows;
}

function gapi(url, opts, token) {
  return fetch(url, {
    ...opts,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...(opts.headers || {}) },
  }).then(async r => {
    if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 180)}`);
    return r.json();
  });
}

// 액세스 토큰 요청. silent=true면 동의 창 없이 시도하고, 안 되면 포기한다
function getDriveToken(silent) {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) return reject(new Error('구글 라이브러리 로딩 전'));
    if (!tokenClient) {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        callback: () => {},
      });
    }
    tokenClient.callback = res => {
      if (res.error || !res.access_token) {
        // 구글이 주는 원인 코드를 그대로 보여준다 (설정 문제 진단에 필요)
        const detail = [res.error, res.error_description].filter(Boolean).join(': ');
        return reject(new Error(detail || '토큰을 받지 못했어요'));
      }
      resolve(res.access_token);
    };
    tokenClient.error_callback = err => {
      const map = {
        popup_closed:          '동의 창을 닫으셨어요',
        popup_failed_to_open:  '팝업이 차단됐어요. 브라우저 팝업 허용을 확인해주세요',
      };
      reject(new Error(map[err?.type] || err?.type || '동의 창을 열 수 없어요'));
    };
    try { tokenClient.requestAccessToken({ prompt: silent ? '' : 'consent' }); }
    catch (e) { reject(e); }
  });
}

async function ensureSpreadsheet(token) {
  if (exportMeta.spreadsheetId) {
    // 파일이 지워졌을 수도 있으니 확인
    try {
      const s = await gapi(`https://sheets.googleapis.com/v4/spreadsheets/${exportMeta.spreadsheetId}?fields=spreadsheetId,spreadsheetUrl,sheets.properties.title`, {}, token);
      return s;
    } catch (e) { exportMeta.spreadsheetId = null; }
  }
  const created = await gapi('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    body: JSON.stringify({ properties: { title: '알람 투두 기록' } }),
  }, token);
  exportMeta.spreadsheetId  = created.spreadsheetId;
  exportMeta.spreadsheetUrl = created.spreadsheetUrl;
  return created;
}

const HEADER = ['날짜', '요일', '시각', '제목', '메모', '반복', '상태'];

// pointer: 내보내기 완료로 표시할 주차 (끝나지 않은 이번 주는 포함하지 않는다)
async function exportWeeks(weeks, { silent = false, pointer = null } = {}) {
  if (exporting || !weeks.length) return { exported: 0 };

  // 기록이 없는 주차는 건너뛴다 — 빈 탭만 잔뜩 생기는 걸 막는다
  const planned = weeks.map(wk => ({ wk, rows: weekRows(wk) })).filter(x => x.rows.length);
  if (!planned.length) {
    if (pointer) { exportMeta.lastExportedWeek = pointer; saveTodos(); }
    return { exported: 0, empty: true };
  }

  exporting = true;
  try {
    const token = await getDriveToken(silent);
    const sheet = await ensureSpreadsheet(token);
    exportMeta.spreadsheetUrl = sheet.spreadsheetUrl || exportMeta.spreadsheetUrl;

    const existing = new Set((sheet.sheets || []).map(s => s.properties.title));
    let done = 0;

    for (const { wk, rows } of planned) {
      if (!existing.has(wk)) {
        await gapi(`https://sheets.googleapis.com/v4/spreadsheets/${exportMeta.spreadsheetId}:batchUpdate`, {
          method: 'POST',
          body: JSON.stringify({ requests: [{ addSheet: { properties: { title: wk } } }] }),
        }, token);
      }
      const { start, end } = weekRange(wk);
      const endShow = new Date(end); endShow.setDate(endShow.getDate() - 1);
      const label = `${wk}  (${start.getMonth()+1}/${start.getDate()} ~ ${endShow.getMonth()+1}/${endShow.getDate()})`;

      await gapi(
        `https://sheets.googleapis.com/v4/spreadsheets/${exportMeta.spreadsheetId}/values/${encodeURIComponent(`'${wk}'!A1`)}?valueInputOption=USER_ENTERED`,
        { method: 'PUT', body: JSON.stringify({ values: [[label], HEADER, ...rows] }) },
        token
      );
      done++;
    }

    if (pointer) exportMeta.lastExportedWeek = pointer;
    exportMeta.lastExportedAt = Date.now();
    saveTodos();                 // 메타를 서버에 동기화
    renderSettingsIfActive();
    return { exported: done, url: exportMeta.spreadsheetUrl };
  } finally {
    exporting = false;
  }
}

const openSheetAction = () => exportMeta.spreadsheetUrl
  ? { label: '시트 열기', run: () => window.open(exportMeta.spreadsheetUrl, '_blank', 'noopener') }
  : null;

async function exportNow() {
  const thisWeek = isoWeekKey(new Date());
  const weeks = [...new Set([...pendingWeeks(), thisWeek])];   // 이번 주는 현재까지 내용으로 포함
  toast('⏳ 시트로 내보내는 중…');
  try {
    // 이번 주는 아직 안 끝났으므로 완료 표시는 지난 주까지만
    const r = await exportWeeks(weeks, { pointer: prevWeekKey(thisWeek) });
    if (r.empty) {
      toast('내보낼 기록이 없어요', '알람이 설정된 할 일이 있어야 시트에 기록됩니다');
      return;
    }
    toast('📄 구글 시트에 저장했어요',
      `${r.exported}개 주차 저장 · 이번 주(${thisWeek}) 포함`,
      '내 드라이브의 "알람 투두 기록" 파일',
      openSheetAction());
  } catch (e) {
    toast('내보내기 실패', String(e.message || e).slice(0, 90), '다시 시도해주세요');
  }
}

// 앱을 열었을 때 밀린 주차가 있으면 조용히 내보낸다 (이미 권한을 준 경우에만)
async function autoExportIfDue() {
  if (!account || !exportMeta.autoExport) return;
  const weeks = pendingWeeks();
  if (!weeks.length) return;
  try {
    const r = await exportWeeks(weeks, { silent: true, pointer: weeks[weeks.length - 1] });
    if (r.exported) {
      toast('📄 주간 기록을 시트에 저장했어요',
        `${r.exported}개 주차 자동 저장`,
        '내 드라이브의 "알람 투두 기록" 파일',
        openSheetAction());
    }
  } catch (e) { /* 조용히 실패 — 설정에서 수동으로 가능 */ }
}

async function toggleAutoExport(el) {
  const on = !el.classList.contains('on');
  if (on) {
    try { await getDriveToken(false); }      // 먼저 권한을 받아둔다
    catch (e) { toast('권한이 필요해요', '구글 드라이브 접근을 허용해주세요'); return; }
  }
  el.classList.toggle('on', on);
  exportMeta.autoExport = on;
  saveTodos();
  if (on) autoExportIfDue();
}

function renderSettingsIfActive() {
  if (activeTab === 'settings') render();
}

// ── Persistence ─────────────────────────────────────────
function loadTodos() {
  try {
    const s = localStorage.getItem('alarm-todo-v2');
    if (s) return JSON.parse(s);
  } catch (e) {}
  localStorage.setItem(SEED_KEY, '1');
  return defaultTodos();
}

function persistLocal() {
  try { localStorage.setItem('alarm-todo-v2', JSON.stringify(todos)); } catch (e) {}
}

function saveTodos(list) {
  if (list) todos = list;
  persistLocal();
  localStorage.removeItem(SEED_KEY);
  queueSync();
}

// 삭제된 항목(묘비)을 제외한 실제 목록
function activeTodos() {
  return todos.filter(t => !t.deleted);
}

function touch(t) {
  t.updatedAt = Date.now();
  return t;
}

function defaultTodos() {
  const d = todayStr();
  const n = Date.now();
  return [
    { id: uid(), title: '팀 스탠드업 준비',  memo: '아젠다 & 주간 목표 확인', alarmTime: d + 'T08:50', repeat: 'weekday', done: false, createdAt: d, updatedAt: n },
    { id: uid(), title: '점심 약속 출발',     memo: '강남역 1번 출구',         alarmTime: d + 'T11:45', repeat: 'none',    done: false, createdAt: d, updatedAt: n },
    { id: uid(), title: '영어 단어 복습',     memo: 'Anki 덱 15개',           alarmTime: d + 'T14:00', repeat: 'daily',   done: true,  createdAt: d, updatedAt: n },
    { id: uid(), title: '운동 (러닝 30분)',   memo: '',                        alarmTime: d + 'T18:30', repeat: 'daily',   done: false, createdAt: d, updatedAt: n },
    { id: uid(), title: '내일 할 일 작성',    memo: '하루 마무리 루틴',         alarmTime: d + 'T23:00', repeat: 'daily',   done: false, createdAt: d, updatedAt: n },
  ];
}

// ── Utilities ────────────────────────────────────────────
function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function fmtTime(dt) {
  if (!dt) return '';
  return new Date(dt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function fmtDate(dt) {
  if (!dt) return '';
  return new Date(dt).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
}

function fmtDateTime(dt) {
  return dt ? fmtDate(dt) + ' ' + fmtTime(dt) : '';
}

function isToday(dt) {
  return !!dt && dt.slice(0, 10) === todayStr();
}

function isPast(dt) {
  return !!dt && new Date(dt) < new Date();
}

function isSoon(dt) {
  if (!dt) return false;
  const diff = new Date(dt) - new Date();
  return diff > 0 && diff < 30 * 60 * 1000;
}

function dotClass(todo) {
  if (todo.done) return 'done';
  if (isSoon(todo.alarmTime)) return 'soon';
  if (!isPast(todo.alarmTime)) return 'up';
  return '';
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildChips(t) {
  let c = '';
  if (t.repeat && t.repeat !== 'none')
    c += `<span class="chip chip-rep">${REPEAT_ICON[t.repeat]} ${REPEAT[t.repeat]}</span>`;
  if (!t.done && isSoon(t.alarmTime))
    c += `<span class="chip chip-soon">곧 알람</span>`;
  else if (!t.done && isPast(t.alarmTime))
    c += `<span class="chip chip-past">지남</span>`;
  if (t.memo)
    c += `<span class="chip chip-memo">📝</span>`;
  return c;
}

// ── Alarm check (every 15 s) ─────────────────────────────
let firedAlarms = {};
try { firedAlarms = JSON.parse(localStorage.getItem('alarm-fired') || '{}'); } catch (e) {}

function checkAlarms() {
  const key = new Date().toISOString().slice(0, 16);
  todos.forEach(todo => {
    if (todo.done || todo.deleted || !todo.alarmTime) return;
    const tk = todo.alarmTime.slice(0, 16);
    const fk = todo.id + '_' + tk;
    if (tk === key && !firedAlarms[fk]) {
      firedAlarms[fk] = true;
      try { localStorage.setItem('alarm-fired', JSON.stringify(firedAlarms)); } catch (e) {}
      triggerAlarm(todo.id);
    }
  });
}

setInterval(checkAlarms, 15000);

// 알람 시간을 바꾸면 이전 시각의 발송 기록을 지워 새 시각에 다시 울리게 한다
function clearFiredAlarm(id, alarmTime) {
  if (!alarmTime) return;
  delete firedAlarms[id + '_' + alarmTime.slice(0, 16)];
  try { localStorage.setItem('alarm-fired', JSON.stringify(firedAlarms)); } catch (e) {}
}

function triggerAlarm(id) {
  const todo = todos.find(t => t.id === id);
  if (!todo) return;
  alarmTodoId = id;
  document.getElementById('ab-title').textContent = todo.title;
  document.getElementById('alarm-banner').classList.add('ring');
}

function dismissAlarm() {
  document.getElementById('alarm-banner').classList.remove('ring');
  alarmTodoId = null;
}

function snoozeAlarm() {
  if (alarmTodoId) {
    const todo = todos.find(t => t.id === alarmTodoId);
    if (todo && todo.alarmTime) {
      const newTime = new Date(new Date(todo.alarmTime).getTime() + 10 * 60 * 1000);
      todo.alarmTime = newTime.toISOString().slice(0, 16);
      touch(todo);
      saveTodos();
      render();
    }
  }
  dismissAlarm();
}

function doneAlarm() {
  if (alarmTodoId) {
    const todo = todos.find(t => t.id === alarmTodoId);
    if (todo) { todo.done = true; touch(todo); }
    saveTodos();
    render();
  }
  dismissAlarm();
}

// ── Tab navigation ───────────────────────────────────────
function switchTab(tab) {
  activeTab = tab;
  ['today', 'all', 'settings'].forEach(t => {
    document.getElementById('tab-' + t)?.classList.toggle('active', t === tab);
    document.getElementById('btab-' + t)?.classList.toggle('active', t === tab);
  });
  render();
}

// ── Render ───────────────────────────────────────────────
function render() {
  const screen = document.getElementById('screen');
  if      (activeTab === 'today')    screen.innerHTML = renderToday();
  else if (activeTab === 'all')      screen.innerHTML = renderAll();
  else                               screen.innerHTML = renderSettings();
}

function renderToday() {
  const now       = new Date();
  const dateLabel = now.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });

  const todayTodos = activeTodos()
    .filter(t => isToday(t.alarmTime))
    .sort((a, b) => a.alarmTime.localeCompare(b.alarmTime));

  const next  = todayTodos.find(t => !t.done && !isPast(t.alarmTime));
  const done  = todayTodos.filter(t => t.done).length;
  const total = todayTodos.length;

  const nextCard = next
    ? `<div class="next-card" onclick="openDetail('${next.id}')">
        <div class="nc-icon">⏰</div>
        <div class="nc-info">
          <div class="nc-label">다음 알람</div>
          <div class="nc-title">${esc(next.title)}</div>
          <div class="nc-time">${fmtTime(next.alarmTime)}</div>
        </div>
      </div>`
    : `<div class="next-card none">
        <div class="nc-icon">✅</div>
        <div class="nc-info">
          <div class="nc-label none-l">오늘 알람</div>
          <div class="nc-title none-t">${total === 0 ? '할 일을 추가해보세요' : '모두 완료했어요!'}</div>
        </div>
      </div>`;

  let tlHtml = '';
  if (todayTodos.length === 0) {
    tlHtml = `<div class="empty">
      <div class="ei">🌅</div>
      <div class="et">오늘 예정된 할 일이 없어요</div>
      <div class="es">+ 버튼으로 추가해보세요</div>
    </div>`;
  } else {
    tlHtml = '<div class="timeline">';
    todayTodos.forEach(t => {
      const chips = buildChips(t);
      tlHtml += `<div class="tl-item">
        <div class="tl-left">
          <div class="tl-time-t">${fmtTime(t.alarmTime).replace(':', '<br>')}</div>
          <div class="tl-dot ${dotClass(t)}"></div>
        </div>
        <div class="todo-card ${t.done ? 'done-card' : ''}" onclick="openDetail('${t.id}')">
          <div class="tc-top">
            <button class="check-btn ${t.done ? 'chk' : ''}"
              onclick="event.stopPropagation();toggleDone('${t.id}')">${t.done ? '✓' : ''}</button>
            <div class="tc-body">
              <div class="tc-title ${t.done ? 'strike' : ''}">${esc(t.title)}</div>
              ${chips ? `<div class="tc-meta">${chips}</div>` : ''}
            </div>
          </div>
        </div>
      </div>`;
    });
    tlHtml += '</div>';
  }

  return `<div class="view">
    <div class="view-header">
      <div class="vt">오늘</div>
      <div class="vs">${dateLabel} · ${done}/${total} 완료</div>
    </div>
    ${nextCard}
    <div class="sec-label">${todayTodos.length > 0 ? '타임라인' : ''}</div>
    ${tlHtml}
  </div>
  <button class="desk-add" onclick="openSheet()" aria-label="할 일 추가">＋</button>`;
}

function renderAll() {
  const all        = activeTodos();
  const pending    = all.filter(t => !t.done).sort((a, b) => (a.alarmTime || '').localeCompare(b.alarmTime || ''));
  const done       = all.filter(t =>  t.done).sort((a, b) => (b.alarmTime || '').localeCompare(a.alarmTime || ''));
  const total      = all.length;
  const todayCount = all.filter(t => isToday(t.alarmTime) && !t.done).length;

  let html = `<div class="view">
    <div class="view-header">
      <div class="vt">전체 목록</div>
      <div class="vs">${total}개 항목 · 오늘 미완료 ${todayCount}개</div>
    </div>
    <div class="stat-bar">
      <div class="stat-item"><div class="stat-num">${total}</div><div class="stat-label">전체</div></div>
      <div class="stat-item"><div class="stat-num" style="color:var(--accent)">${pending.length}</div><div class="stat-label">미완료</div></div>
      <div class="stat-item"><div class="stat-num" style="color:var(--green)">${done.length}</div><div class="stat-label">완료</div></div>
    </div>`;

  if (pending.length) {
    html += `<div class="sec-label">미완료 · ${pending.length}개</div><div class="all-list">`;
    pending.forEach(t => {
      const rep = t.repeat !== 'none' ? ` · ${REPEAT_ICON[t.repeat]} ${REPEAT[t.repeat]}` : '';
      html += `<div class="all-card" onclick="openDetail('${t.id}')">
        <button class="check-btn" onclick="event.stopPropagation();toggleDone('${t.id}')"></button>
        <div class="ac-info">
          <div class="ac-title">${esc(t.title)}</div>
          <div class="ac-time">⏰ ${t.alarmTime ? fmtDateTime(t.alarmTime) : '알람 없음'}${rep}</div>
        </div>
        <button class="del-btn" onclick="event.stopPropagation();openSheet('${t.id}')" aria-label="수정">✏️</button>
        <button class="del-btn" onclick="event.stopPropagation();deleteTodo('${t.id}')" aria-label="삭제">🗑</button>
      </div>`;
    });
    html += '</div>';
  }

  if (done.length) {
    html += `<div class="sec-label">완료 · ${done.length}개</div><div class="all-list">`;
    done.forEach(t => {
      html += `<div class="all-card done-card" onclick="openDetail('${t.id}')">
        <button class="check-btn chk" onclick="event.stopPropagation();toggleDone('${t.id}')">✓</button>
        <div class="ac-info">
          <div class="ac-title strike">${esc(t.title)}</div>
          <div class="ac-time">⏰ ${t.alarmTime ? fmtDateTime(t.alarmTime) : '—'}</div>
        </div>
        <button class="del-btn" onclick="event.stopPropagation();deleteTodo('${t.id}')" aria-label="삭제">🗑</button>
      </div>`;
    });
    html += '</div>';
  }

  if (!total) {
    html += `<div class="empty"><div class="ei">📋</div><div class="et">아직 할 일이 없어요</div><div class="es">+ 버튼으로 추가해보세요</div></div>`;
  }

  return html + '</div>'
    + `<button class="desk-add" onclick="openSheet()" aria-label="할 일 추가">＋</button>`;
}

function renderSettings() {
  return `<div class="view">
    <div class="view-header">
      <div class="vt">설정</div>
      <div class="vs">알람 & 환경설정</div>
    </div>
    <div class="settings-wrap">
      <div class="sec-label">알람</div>
      <div class="sett-block">
        <div class="sett-row">
          <div class="sett-left"><span class="sett-ic">🔔</span><span class="sett-name">알림 허용</span></div>
          <button class="toggle on" onclick="this.classList.toggle('on')"></button>
        </div>
        <div class="sett-row">
          <div class="sett-left"><span class="sett-ic">📳</span><span class="sett-name">진동 알람</span></div>
          <button class="toggle on" onclick="this.classList.toggle('on')"></button>
        </div>
        <div class="sett-row" onclick="testAlarm()">
          <div class="sett-left"><span class="sett-ic">🧪</span><span class="sett-name">알람 테스트</span></div>
          <span class="sett-arr">›</span>
        </div>
      </div>
      <div class="sec-label">구글 시트 내보내기</div>
      <div class="sett-block">
        ${account ? `
        <div class="sett-row" onclick="exportNow()">
          <div class="sett-left"><span class="sett-ic">📄</span><span class="sett-name">지금 시트로 내보내기</span></div>
          <span class="sett-arr">›</span>
        </div>
        <div class="sett-row">
          <div class="sett-left"><span class="sett-ic">🔁</span><span class="sett-name">주간 자동 내보내기</span></div>
          <button class="toggle ${exportMeta.autoExport ? 'on' : ''}" onclick="toggleAutoExport(this)"></button>
        </div>
        ${exportMeta.spreadsheetUrl ? `
        <div class="sett-row" onclick="window.open('${esc(exportMeta.spreadsheetUrl)}','_blank','noopener')">
          <div class="sett-left"><span class="sett-ic">🔗</span><span class="sett-name">시트 열기</span></div>
          <span class="sett-arr">›</span>
        </div>` : ''}
        ` : `
        <div class="sett-row" style="cursor:default">
          <div class="sett-left"><span class="sett-ic">🔒</span><span class="sett-name" style="color:var(--text2)">로그인하면 사용할 수 있어요</span></div>
        </div>`}
      </div>
      ${account ? `<div class="sett-note">
        ${exportMeta.lastExportedWeek
          ? `마지막 내보낸 주차 ${esc(exportMeta.lastExportedWeek)}`
          : '아직 내보낸 기록이 없어요'}
        · 앱이 만든 시트에만 접근합니다
      </div>` : ''}

      <div class="sec-label">앱 설치</div>
      <div class="sett-block">
        <div class="sett-row" onclick="showInstallModal()">
          <div class="sett-left"><span class="sett-ic">📲</span><span class="sett-name">앱으로 설치하기</span></div>
          <span class="sett-arr">›</span>
        </div>
      </div>
      <div class="sec-label">데이터</div>
      <div class="sett-block">
        <div class="sett-row" onclick="if(confirm('모든 완료 항목을 삭제할까요?')){clearDone();render()}">
          <div class="sett-left"><span class="sett-ic">🧹</span><span class="sett-name">완료 항목 정리</span></div>
          <span class="sett-arr">›</span>
        </div>
        <div class="sett-row" onclick="if(confirm('모든 데이터를 초기화할까요?')){resetAll()}">
          <div class="sett-left"><span class="sett-ic">🔄</span><span class="sett-name">데이터 초기화</span></div>
          <span class="sett-arr">›</span>
        </div>
      </div>
      <div class="sec-label">앱 정보</div>
      <div class="sett-block">
        <div class="sett-row">
          <div class="sett-left"><span class="sett-ic">⏰</span><span class="sett-name">알람 투두</span></div>
          <span class="sett-arr" style="font-size:.8rem;color:var(--text3)">v1.0</span>
        </div>
      </div>
    </div>
    <div class="sett-ver">PRD Phase 1 · 2026-12-12</div>
  </div>`;
}

// ── Detail view ──────────────────────────────────────────
function openDetail(id) {
  detailId = id;
  const todo = todos.find(t => t.id === id);
  if (!todo) return;

  document.getElementById('detail-body').innerHTML = `
    <div class="dt-title">${esc(todo.title)}</div>
    <div class="dt-row">
      <div class="dt-icon">⏰</div>
      <div><div class="dt-label">알람 시간</div><div class="dt-value">${todo.alarmTime ? fmtDateTime(todo.alarmTime) : '설정 없음'}</div></div>
    </div>
    <div class="dt-row">
      <div class="dt-icon">🔄</div>
      <div><div class="dt-label">반복</div><div class="dt-value">${REPEAT[todo.repeat] || '—'}</div></div>
    </div>
    ${todo.memo ? `<div class="dt-row">
      <div class="dt-icon">📝</div>
      <div><div class="dt-label">메모</div><div class="dt-value">${esc(todo.memo)}</div></div>
    </div>` : ''}
    <div class="dt-row">
      <div class="dt-icon">${todo.done ? '✅' : '⬜'}</div>
      <div><div class="dt-label">상태</div><div class="dt-value">${todo.done ? '완료' : '미완료'}</div></div>
    </div>`;

  document.getElementById('detail-actions').innerHTML = `
    <button class="da-btn da-del" onclick="deleteAndBack()">🗑 삭제</button>
    <button class="da-btn da-edit" onclick="editFromDetail()">✏️ 수정</button>
    <button class="da-btn da-done ${todo.done ? 'undone' : ''}" onclick="toggleAndBack()">
      ${todo.done ? '↩ 미완료로' : '✓ 완료 처리'}
    </button>`;

  document.getElementById('detail-overlay').classList.add('open');
  if (window.innerWidth >= 640) {
    document.getElementById('overlay').classList.add('open');
  }
}

function closeDetail() {
  document.getElementById('detail-overlay').classList.remove('open');
  document.getElementById('overlay').classList.remove('open');
  detailId = null;
}

function deleteAndBack() {
  if (detailId) deleteTodo(detailId);
  closeDetail();
}

function toggleAndBack() {
  if (detailId) toggleDone(detailId);
  closeDetail();
}

function editFromDetail() {
  const id = detailId;
  closeDetail();
  if (id) setTimeout(() => openSheet(id), 180);
}

// ── CRUD ─────────────────────────────────────────────────
function toggleDone(id) {
  const t = todos.find(t => t.id === id);
  if (t) { t.done = !t.done; touch(t); }
  saveTodos();
  render();
}

// 하드 삭제 대신 묘비 처리 — 다른 기기에도 삭제가 전파되도록
function deleteTodo(id) {
  const t = todos.find(t => t.id === id);
  if (t) { t.deleted = true; touch(t); }
  saveTodos();
  render();
}

function clearDone() {
  todos.forEach(t => { if (t.done && !t.deleted) { t.deleted = true; touch(t); } });
  saveTodos();
}

function resetAll() {
  todos.forEach(t => { if (!t.deleted) { t.deleted = true; touch(t); } });
  todos = todos.concat(defaultTodos());
  saveTodos();
  render();
}

function testAlarm() {
  const sample = todos.find(t => !t.done) || { id: 'test', title: '테스트 알람' };
  triggerAlarm(sample.id);
}

// ── Add / Edit sheet ─────────────────────────────────────
function defaultAlarmTime() {
  const now = new Date();
  now.setHours(now.getHours() + 1, 0, 0, 0);
  return new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

// id를 넘기면 수정 모드, 없으면 새로 추가
function openSheet(id) {
  const edit = id ? todos.find(t => t.id === id && !t.deleted) : null;
  editingId = edit ? edit.id : null;

  if (edit) {
    document.getElementById('f-title').value = edit.title || '';
    // 알람 시간이 없으면 기본값을 넣는다 — 비워두면 저장 버튼이 막혀 수정 자체가 불가능해진다
    document.getElementById('f-time').value  = edit.alarmTime || defaultAlarmTime();
    document.getElementById('f-memo').value  = edit.memo || '';
    currentRep = edit.repeat || 'none';
  } else {
    document.getElementById('f-time').value  = defaultAlarmTime();
    document.getElementById('f-title').value = '';
    document.getElementById('f-memo').value  = '';
    currentRep = 'none';
  }

  document.querySelector('.sh-title').textContent   = edit ? '할 일 수정' : '새 할 일 추가';
  document.getElementById('save-btn').textContent   = edit ? '수정 완료'  : '저장하기';
  document.querySelectorAll('.rep-chip').forEach(c => c.classList.toggle('sel', c.dataset.rep === currentRep));
  checkSaveBtn();

  const vb = document.getElementById('voice-box');
  vb.hidden = true;
  vb.className = 'voice-box';
  vb.querySelector('.vb-parsed')?.remove();

  document.getElementById('overlay').classList.add('open');
  document.getElementById('add-sheet').classList.add('open');
  setTimeout(() => document.getElementById('f-title').focus(), 350);
}

function closeSheet() {
  stopVoice();
  editingId = null;
  document.getElementById('overlay').classList.remove('open');
  document.getElementById('add-sheet').classList.remove('open');
  if (detailId) closeDetail();
}

function selectRep(el) {
  currentRep = el.dataset.rep;
  document.querySelectorAll('.rep-chip').forEach(c => c.classList.toggle('sel', c === el));
}

function checkSaveBtn() {
  const title = document.getElementById('f-title').value.trim();
  const time  = document.getElementById('f-time').value;
  document.getElementById('save-btn').disabled = !(title && time);

  // 왜 저장이 안 되는지 알려준다
  const hint = document.getElementById('save-hint');
  let msg = '';
  if (!title && !time) msg = '제목과 알람 시간을 입력해주세요';
  else if (!title)     msg = '제목을 입력해주세요';
  else if (!time)      msg = '알람 시간을 선택해주세요';
  hint.textContent = msg;
  hint.hidden = !msg;
}

let toastTimer = null;

function hideToast() {
  document.getElementById('toast').classList.remove('show');
}

// msg: 제목줄 / detail: 무엇을 / where: 어디에 / action: { label, run }
function toast(msg, detail, where, action) {
  const el = document.getElementById('toast');
  document.getElementById('toast-msg').textContent = msg;

  const d = document.getElementById('toast-detail');
  d.textContent = detail || '';
  d.hidden = !detail;

  const w = document.getElementById('toast-where');
  w.textContent = where || '';
  w.hidden = !where;

  const a = document.getElementById('toast-action');
  if (action) {
    a.textContent = action.label;
    a.hidden = false;
    a.onclick = () => { hideToast(); action.run(); };
  } else {
    a.hidden = true;
    a.onclick = null;
  }

  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5000 : 2600);
}

function saveTodo() {
  const title = document.getElementById('f-title').value.trim();
  const time  = document.getElementById('f-time').value;
  const memo  = document.getElementById('f-memo').value.trim();
  if (!title || !time) return;

  const wasEditing = !!editingId;
  const savedRep   = currentRep;   // closeSheet 이후에도 쓰이므로 미리 확보
  if (wasEditing) {
    const t = todos.find(x => x.id === editingId);
    if (t) {
      // 알람 시간을 바꿨으면 그 시각에 다시 울려야 하므로 발송 기록을 지운다
      if (t.alarmTime !== time) clearFiredAlarm(t.id, t.alarmTime);
      t.title = title; t.memo = memo; t.alarmTime = time; t.repeat = currentRep;
      touch(t);
    }
  } else {
    todos.push({ id: uid(), title, memo, alarmTime: time, repeat: currentRep, done: false, createdAt: todayStr(), updatedAt: Date.now() });
  }

  saveTodos();
  closeSheet();

  const onToday = isToday(time);
  if (onToday) switchTab('today');
  else render();

  // 어떤 내용이 · 언제 · 어느 화면에 저장됐는지 알려준다
  // (오늘이 아닌 날짜로 저장하면 오늘 화면에 안 보여 저장이 안 된 것처럼 보인다)
  const rep  = savedRep !== 'none' ? ` · ${REPEAT[savedRep]}` : '';
  const when = onToday ? `오늘 ${fmtTime(time)}` : fmtDateTime(time);
  const jump = !onToday && activeTab !== 'all';

  toast(
    (wasEditing ? '✏️ 수정했어요' : '✓ 추가했어요'),
    `${title} · ${when}${rep}`,
    onToday ? '오늘 목록에 있어요' : '오늘이 아니라 전체 목록에 있어요',
    jump ? { label: '전체 보기', run: () => switchTab('all') } : null
  );
}

// 미지원 브라우저에서는 음성 버튼 숨김
if (!voiceSupported()) {
  document.getElementById('mic-btn').classList.add('off');
  document.getElementById('voice-quick-btn').classList.add('off');
}

// ── Keyboard ─────────────────────────────────────────────
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (document.getElementById('im-panel').classList.contains('open'))      closeInstallModal();
  else if (document.getElementById('add-sheet').classList.contains('open')) closeSheet();
  else if (document.getElementById('detail-overlay').classList.contains('open')) closeDetail();
  else if (document.getElementById('alarm-banner').classList.contains('ring')) dismissAlarm();
});

// ── Init ─────────────────────────────────────────────────
render();
initAuth();
