
/* ============================================================
 * GitHub 数据读写适配层
 * 本地优先：所有 saveRaw 立即写 localStorage；已配置时再异步同步到
 * GitHub 仓库的 data/state.json。冲突时保留双方，绝不静默覆盖。
 * 控制台 / 后续设置页可通过 window.MathBankCloud 调用。
 * ============================================================ */
(function () {
  'use strict';

  var CONFIG_KEY = 'mathbank_cloud_config_v1';
  var STATUS_KEY = 'mathbank_cloud_status_v1';
  var INIT_KEY = 'mathbank_cloud_initialized_v1';
  var DEVICE_KEY = 'mathbank_cloud_device_v1';
  var DEFAULT_CONFIG = {
    owner: 'kennykaipro',
    repo: 'yoyomathtest',
    branch: 'main',
    path: 'data/state.json',
    token: '',
    enabled: true,
    autoSync: true,
    debounceMs: 30000
  };

  var config = readJSON(CONFIG_KEY, null) || null;
  var savedStatus = readJSON(STATUS_KEY, {}) || {};
  var dirty = !!savedStatus.dirty;
  var dirtyKeys = savedStatus.dirtyKeys || {};
  var lastRemoteSha = savedStatus.lastRemoteSha || null;
  var lastSyncAt = savedStatus.lastSyncAt || 0;
  var state = savedStatus.state || 'idle';
  var lastError = savedStatus.lastError || '';
  var conflictAt = savedStatus.conflictAt || 0;
  var booting = true;
  var applyingRemote = false;
  var syncing = false;
  var currentSync = null;
  var syncTimer = null;
  var listeners = [];
  var deviceId = null;
  try { deviceId = localStorage.getItem(DEVICE_KEY); } catch (e) {}
  if (!deviceId) {
    deviceId = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    try { localStorage.setItem(DEVICE_KEY, deviceId); } catch (e) {}
  }

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function isConfigured() {
    return !!(config && config.enabled && config.owner && config.repo && config.branch && config.path && config.token);
  }
  function cleanConfig(c) {
    return {
      owner: String(c.owner || '').trim(),
      repo: String(c.repo || '').trim(),
      branch: String(c.branch || 'main').trim(),
      path: String(c.path || 'data/state.json').trim().replace(/^\/+/, ''),
      token: String(c.token || '').trim(),
      enabled: c.enabled !== false,
      autoSync: c.autoSync !== false,
      debounceMs: Math.max(5000, Number(c.debounceMs) || 30000)
    };
  }
  function publicStatus() {
    return {
      configured: isConfigured(),
      enabled: !!(config && config.enabled),
      owner: config ? config.owner : '',
      repo: config ? config.repo : '',
      branch: config ? config.branch : 'main',
      path: config ? config.path : 'data/state.json',
      autoSync: config ? config.autoSync : true,
      state: state,
      dirty: dirty,
      dirtyKeys: Object.keys(dirtyKeys),
      lastSyncAt: lastSyncAt,
      lastError: lastError,
      conflictAt: conflictAt,
      deviceId: deviceId,
      syncing: syncing
    };
  }
  function persistStatus() { writeJSON(STATUS_KEY, publicStatus()); }
  function setState(next, error) {
    state = next;
    if (error !== undefined) lastError = error || '';
    persistStatus();
    emit();
  }
  function emit() {
    var detail = publicStatus();
    listeners.slice().forEach(function (fn) { try { fn(detail); } catch (e) {} });
    try {
      if (typeof document !== 'undefined' && document.dispatchEvent && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('mathbank-cloud-status', { detail: detail }));
      }
    } catch (e) {}
  }
  function onChange(fn) {
    if (typeof fn === 'function') listeners.push(fn);
    return function () { listeners = listeners.filter(function (x) { return x !== fn; }); };
  }

  function snapshot() {
    return {
      schemaVersion: 1,
      updatedAt: Date.now(),
      accounts: accounts,
      userData: userData,
      questions: questions,
      pins: pins
    };
  }
  function snapshotText() { return JSON.stringify(snapshot(), null, 2); }
  function validateSnapshot(snap) {
    if (!snap || typeof snap !== 'object') throw new Error('备份格式不正确');
    if (snap.schemaVersion !== 1) throw new Error('备份版本不受支持');
    if (!snap.accounts || !Array.isArray(snap.accounts.list)) throw new Error('备份缺少孩子账号');
    if (!snap.userData || typeof snap.userData !== 'object' || Array.isArray(snap.userData)) throw new Error('备份缺少孩子数据');
    if (!Array.isArray(snap.questions)) throw new Error('备份缺少题库');
    if (!snap.pins || typeof snap.pins !== 'object') throw new Error('备份缺少后台口令');
    return true;
  }
  function encodeBase64(text) {
    if (typeof TextEncoder === 'function') {
      var bytes = new TextEncoder().encode(text);
      var binary = '';
      for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return btoa(binary);
    }
    return btoa(unescape(encodeURIComponent(text)));
  }
  function decodeBase64(text) {
    var binary = atob(text);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (typeof TextDecoder === 'function') return new TextDecoder().decode(bytes);
    return decodeURIComponent(escape(String.fromCharCode.apply(null, bytes)));
  }

  function apiUrl(path) { return 'https://api.github.com/repos/' + config.owner + '/' + config.repo + '/' + path; }
  function apiHeaders(extra) {
    var h = {
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + config.token,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'mathbank-cloud-sync'
    };
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }
  function encodedPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }
  function httpError(status, message) {
    var err = new Error(message || ('GitHub 返回 HTTP ' + status));
    err.httpStatus = status;
    return err;
  }
  function fetchRemoteFile() {
    var url = apiUrl('contents/' + encodedPath(config.path)) + '?ref=' + encodeURIComponent(config.branch);
    return fetch(url, { headers: apiHeaders(), cache: 'no-store' }).then(function (res) {
      if (res.status === 404) return { exists: false, sha: null, text: '' };
      if (!res.ok) throw httpError(res.status, res.status === 401 || res.status === 403 ? '令牌无效或没有仓库读写权限' : '读取云端数据失败（HTTP ' + res.status + '）');
      return res.json().then(function (meta) {
        if (!meta || meta.type !== 'file') throw new Error('云端路径不是文件');
        if (meta.content && meta.encoding === 'base64') {
          return { exists: true, sha: meta.sha, size: meta.size || 0, text: decodeBase64(meta.content) };
        }
        if (meta.size > 1024 * 1024) {
          return fetch(url, { headers: apiHeaders({ 'Accept': 'application/vnd.github.raw+json' }), cache: 'no-store' }).then(function (raw) {
            if (!raw.ok) throw httpError(raw.status, '读取云端大文件失败（HTTP ' + raw.status + '）');
            return raw.text().then(function (text) {
              return { exists: true, sha: meta.sha, size: meta.size, text: text };
            });
          });
        }
        return { exists: true, sha: meta.sha, size: meta.size || 0, text: meta.content || '' };
      });
    });
  }
  function putRemoteFile(text, sha, targetPath, message) {
    var data = {
      message: message || ('Sync mathbank data ' + new Date().toISOString()),
      content: encodeBase64(text),
      branch: config.branch
    };
    if (sha) data.sha = sha;
    return fetch(apiUrl('contents/' + encodedPath(targetPath || config.path)), {
      method: 'PUT',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(data)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (res.status === 409 || res.status === 422) {
          var err = httpError(res.status, '云端数据已被其他设备修改，已保留双方版本');
          err.conflict = true;
          throw err;
        }
        if (!res.ok) throw httpError(res.status, (body && body.message) || ('写入云端失败（HTTP ' + res.status + '）'));
        return body;
      });
    });
  }

  function applySnapshot(snap, fromRemote) {
    validateSnapshot(snap);
    applyingRemote = true;
    try {
      accounts = snap.accounts;
      userData = snap.userData;
      questions = snap.questions;
      pins = snap.pins;
      saveRaw(STORE_USERS, accounts);
      saveRaw(STORE_USERDATA, userData);
      saveRaw(STORE_Q, questions);
      saveRaw(STORE_PIN, pins);
      activeUser = accounts.list.find(function (u) { return u.id === accounts.activeId; }) || null;
      slot = ensureUserSlot(activeUser ? activeUser.id : '__guest__');
      progress = slot.progress;
      settings = slot.settings;
      pointStats = slot.pointStats;
      studyLog = slot.studyLog;
      rewards = slot.rewards;
      teacherNotes = slot.teacherNotes;
      session = null;
      photoDrafts = [];
    } finally {
      applyingRemote = false;
    }
    if (!fromRemote) markDirty(STORE_USERS);
    if (typeof render === 'function') render();
  }
  function applyRemote(remote) {
    var snap = JSON.parse(remote.text);
    applySnapshot(snap, true);
    lastRemoteSha = remote.sha;
    conflictAt = 0;
    setState('synced', '');
    return { pulled: true };
  }
  function saveConflict(localText, remoteSha) {
    var dir = config.path.split('/').slice(0, -1).join('/');
    var target = (dir ? dir + '/' : '') + 'conflicts/' + deviceId + '-' + Date.now() + '.json';
    var snap = JSON.parse(localText);
    snap._conflict = { remoteSha: remoteSha, deviceId: deviceId, createdAt: new Date().toISOString() };
    return putRemoteFile(JSON.stringify(snap, null, 2), null, target, 'Keep local conflict copy ' + deviceId).then(function () {
      conflictAt = Date.now();
      setState('conflict', '检测到多设备冲突，本地与云端版本均已保留，请家长处理');
      return { conflict: true, conflictPath: target };
    });
  }

  function doSync(options) {
    options = options || {};
    var text = snapshotText();
    var byteLength = typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : new Blob([text]).size;
    if (byteLength > 25 * 1024 * 1024) {
      return Promise.reject(new Error('数据超过 25MB，请先拆分照片或归档历史数据后再同步'));
    }
    setState('syncing', '');
    return fetchRemoteFile().then(function (remote) {
      var remoteChanged = remote.exists && lastRemoteSha && remote.sha !== lastRemoteSha;
      if (remote.exists && !lastRemoteSha && !dirty && !options.force) return applyRemote(remote);
      if (remoteChanged && !dirty && !options.force) return applyRemote(remote);
      if (remoteChanged && dirty && !options.force) return saveConflict(text, remote.sha);
      if (remote.exists && !dirty && lastRemoteSha === remote.sha && !options.force) {
        setState('synced', '');
        return { upToDate: true };
      }
      return putRemoteFile(text, remote.exists ? remote.sha : null, config.path).then(function (body) {
        lastRemoteSha = body.content && body.content.sha ? body.content.sha : lastRemoteSha;
        dirty = false;
        dirtyKeys = {};
        lastSyncAt = Date.now();
        conflictAt = 0;
        setState('synced', '');
        return { uploaded: true, sha: lastRemoteSha };
      });
    });
  }
  function syncNow(options) {
    if (!isConfigured()) return Promise.reject(new Error('请先配置 GitHub 仓库和令牌'));
    if (currentSync) return currentSync;
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    syncing = true;
    emit();
    function finish() {
      syncing = false;
      currentSync = null;
      persistStatus();
      emit();
      if (dirty && config && config.autoSync && state === 'offline') scheduleSync(60000);
    }
    currentSync = doSync(options).then(function (result) {
      finish();
      return result;
    }, function (err) {
      var status = err.httpStatus;
      if (status === 401 || status === 403) {
        setState('auth-error', '令牌无效或权限不足，请重新配置');
      } else if (err.conflict) {
        setState('conflict', err.message);
      } else if (!status || status >= 500 || err.name === 'TypeError') {
        setState('offline', '网络不可用，数据已保存在本机，联网后会自动重试');
      } else {
        setState('error', err.message || '同步失败');
      }
      finish();
      throw err;
    });
    return currentSync;
  }

  function pullFromRemote(options) {
    options = options || {};
    if (!isConfigured()) return Promise.reject(new Error('请先配置 GitHub 仓库和令牌'));
    if (dirty && !options.force) return Promise.reject(new Error('本机有未上传的修改，请先同步或强制拉取'));
    setState('syncing', '');
    return fetchRemoteFile().then(function (remote) {
      if (!remote.exists) throw httpError(404, '云端还没有数据，请先在原设备上上传本地数据');
      return applyRemote(remote);
    }).catch(function (err) {
      if (err.httpStatus === 401 || err.httpStatus === 403) setState('auth-error', '令牌无效或权限不足，请重新配置');
      else if (!err.httpStatus || err.name === 'TypeError') setState('offline', '网络不可用，请联网后重试');
      else setState('error', err.message || '拉取失败');
      throw err;
    });
  }

  function markDirty(key) {
    if (booting || applyingRemote || !isConfigured()) return;
    var wasDirty = dirty;
    dirty = true;
    if (key) dirtyKeys[key] = true;
    if (!wasDirty) {
      lastError = '';
      setState('pending', '');
    } else {
      persistStatus();
    }
    scheduleSync();
  }
  function scheduleSync(delay) {
    if (!isConfigured() || !config.autoSync || !dirty || syncing) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      syncTimer = null;
      syncNow().catch(function () {});
    }, delay || config.debounceMs || 30000);
  }
  function configure(next) {
    var merged = cleanConfig(Object.assign({}, config || DEFAULT_CONFIG, next || {}));
    if (!/^[A-Za-z0-9_.-]+$/.test(merged.owner) || !/^[A-Za-z0-9_.-]+$/.test(merged.repo)) {
      return Promise.reject(new Error('GitHub 用户名或仓库名格式不正确'));
    }
    if (!merged.token) return Promise.reject(new Error('请填写 GitHub 令牌'));
    config = merged;
    writeJSON(CONFIG_KEY, config);
    try { localStorage.setItem(INIT_KEY, '1'); } catch (e) {}
    persistStatus();
    emit();
    return Promise.resolve(publicStatus());
  }
  function clearConfig() {
    config = null;
    dirty = false;
    dirtyKeys = {};
    lastRemoteSha = null;
    lastError = '';
    try { localStorage.removeItem(CONFIG_KEY); } catch (e) {}
    setState('idle', '');
    return publicStatus();
  }
  function exportSnapshot() {
    var d = new Date();
    function p(n) { return String(n).padStart(2, '0'); }
    var name = 'mathbank-backup-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
    downloadText(name, snapshotText(), 'application/json;charset=utf-8');
    return name;
  }
  function restoreSnapshot(snap, options) {
    validateSnapshot(snap);
    applySnapshot(snap, false);
    if (isConfigured()) {
      setState('pending', '已从备份恢复，等待上传');
      scheduleSync();
    }
    return publicStatus();
  }
  function bootstrap() {
    booting = false;
    persistStatus();
    if (!isConfigured()) return;
    var initialized = false;
    try { initialized = localStorage.getItem(INIT_KEY) === '1'; } catch (e) {}
    if (!initialized) {
      pullFromRemote().catch(function () {});
    } else if (dirty) {
      scheduleSync();
    }
    try {
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('online', function () { if (dirty) syncNow().catch(function () {}); });
      }
      if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('visibilitychange', function () {
          if (document.hidden && dirty && isConfigured()) syncNow().catch(function () {});
        });
      }
    } catch (e) {}
  }

  window.MathBankCloud = {
    configure: configure,
    clearConfig: clearConfig,
    syncNow: syncNow,
    pullFromRemote: pullFromRemote,
    markDirty: markDirty,
    snapshot: snapshot,
    exportSnapshot: exportSnapshot,
    restoreSnapshot: restoreSnapshot,
    status: publicStatus,
    onChange: onChange,
    bootstrap: bootstrap
  };
})();

/* 初中数学刷题库 · 本地单机版逻辑 */
/* 初中数学刷题库 · 本地单机版逻辑（多孩子账号版） */
var STORE_Q = 'mathbank_questions_v1';
var STORE_P = 'mathbank_progress_v1';
var STORE_S = 'mathbank_settings_v1';
var STORE_PT = 'mathbank_points_v1';
var STORE_LOG = 'mathbank_log_v1';
var STORE_ROLE = 'mathbank_role_v1';
var STORE_REWARDS = 'mathbank_rewards_v1';
var STORE_NOTES = 'mathbank_notes_v1';
var STORE_PIN = 'mathbank_pins_v1';
var STORE_USERS = 'mathbank_users_v1';
var STORE_USERDATA = 'mathbank_userdata_v1';

var PAGE_TITLE = {
  home: '学习面板', practice: '刷题中心', photo: '拍照录错题', wrong: '错题本',
  knowledge: '知识点图谱', target: '常错题定向测试', calc: '计算专项', key: '期中期末重点复习', archive: '复习档案',
  duel: '同桌竞技', rewards: '我的小铺', parent: '家长看板', teacher: '老师看板',
  stats: '学习数据', bank: '题库管理', guide: '规划说明'
};

function hashPass(s) {
  var h = 5381;
  s = String(s || '');
  for (var i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
  return 'h' + (h >>> 0).toString(36);
}
function newUid() {
  return 'u' + Date.now().toString(36) + Math.floor(Math.random() * 10000).toString(36);
}
function defaultSlot() {
  return {
    progress: {},
    settings: { grades: GRADES.map(function (g) { return g.id; }), dailyGoal: 20 },
    pointStats: {},
    studyLog: [],
    rewards: { points: 0, owned: [], equipped: { bg: '', hat: '', badge: '' }, history: [] },
    teacherNotes: {}
  };
}
function ensureUserSlot(uid) {
  if (!userData[uid]) userData[uid] = defaultSlot();
  var s = userData[uid];
  if (!s.settings) s.settings = defaultSlot().settings;
  if (!s.rewards) s.rewards = defaultSlot().rewards;
  if (!s.progress) s.progress = {};
  if (!s.pointStats) s.pointStats = {};
  if (!Array.isArray(s.studyLog)) s.studyLog = [];
  if (!s.teacherNotes) s.teacherNotes = {};
  s.rewards.equipped = s.rewards.equipped || { bg: '', hat: '', badge: '' };
  s.rewards.owned = s.rewards.owned || [];
  s.rewards.history = s.rewards.history || [];
  return s;
}
function persistSlot() { saveRaw(STORE_USERDATA, userData); }

var accounts = load(STORE_USERS, null);
var userData = load(STORE_USERDATA, {});
var pins = load(STORE_PIN, null);
var legacySettings = load(STORE_S, null);
var migratedUid = null;

if (!pins) pins = (legacySettings && legacySettings.pins) || { parent: '1234', teacher: '5678' };
saveRaw(STORE_PIN, pins);

if (!accounts || !Array.isArray(accounts.list)) {
  accounts = { list: [], activeId: null };
  var hadOld = false;
  [STORE_P, STORE_PT, STORE_LOG, STORE_REWARDS, STORE_NOTES, STORE_S].forEach(function (k) {
    try { if (localStorage.getItem(k) !== null) hadOld = true; } catch (e) {}
  });
  if (hadOld) {
    migratedUid = newUid();
    accounts.list.push({ id: migratedUid, name: '默认孩子', username: 'default', pass: hashPass('123456'), createdAt: Date.now() });
    accounts.activeId = migratedUid;
    userData[migratedUid] = {
      progress: load(STORE_P, {}),
      settings: legacySettings || defaultSlot().settings,
      pointStats: load(STORE_PT, {}),
      studyLog: load(STORE_LOG, []),
      rewards: load(STORE_REWARDS, defaultSlot().rewards),
      teacherNotes: load(STORE_NOTES, {})
    };
    delete userData[migratedUid].settings.pins;
  }
  saveRaw(STORE_USERS, accounts);
}

var questions = load(STORE_Q, null);
if (!questions || !questions.length) questions = JSON.parse(JSON.stringify(DEFAULT_QUESTIONS));
// 教材真题增量合并：把 DEFAULT_QUESTIONS 中带 src 的教材题补进已有题库，不覆盖用户已有题目。
// 只在教材题 id 完全缺失时追加，保证升级后老用户也能看到新录入的教材真题。
if (typeof DEFAULT_QUESTIONS !== 'undefined') {
  var _knownIds = {};
  questions.forEach(function (q) { _knownIds[q.id] = true; });
  var _addedTextbook = 0;
  DEFAULT_QUESTIONS.forEach(function (q) {
    if (q.src && !_knownIds[q.id]) {
      questions.push(JSON.parse(JSON.stringify(q)));
      _knownIds[q.id] = true;
      _addedTextbook++;
    }
  });
  if (_addedTextbook) saveRaw(STORE_Q, questions);
}
if (migratedUid) questions.forEach(function (q) { if (q.type === 'image' && !q.ownerId) q.ownerId = migratedUid; });

var activeUser = accounts.list.find(function (u) { return u.id === accounts.activeId; }) || null;
var slot = ensureUserSlot(activeUser ? activeUser.id : '__guest__');

var progress = slot.progress;
var settings = slot.settings;
var pointStats = slot.pointStats;
var studyLog = slot.studyLog;
var rewards = slot.rewards;
var teacherNotes = slot.teacherNotes;
var photoDrafts = [];
var currentPage = 'home';
var session = null;
var role = activeUser ? load(STORE_ROLE, 'child') : 'child';

var SHOP_ITEMS = [
  { id: 'bg-sky', cat: 'bg', name: '晴空蓝', desc: '清爽的开始', price: 0, color: '#dcecff' },
  { id: 'bg-sakura', cat: 'bg', name: '樱花粉', desc: '甜甜的好心情', price: 30, color: '#ffe3ee' },
  { id: 'bg-mint', cat: 'bg', name: '薄荷绿', desc: '安静专注一点', price: 40, color: '#dcf5e9' },
  { id: 'bg-star', cat: 'bg', name: '星夜蓝', desc: '像夜晚的星空', price: 60, color: '#2f3a6b' },
  { id: 'hat-bow', cat: 'hat', name: '蝴蝶结', desc: '小小的仪式感', price: 20 },
  { id: 'hat-beret', cat: 'hat', name: '贝雷帽', desc: '今天也很文艺', price: 35 },
  { id: 'hat-clip', cat: 'hat', name: '星星发夹', desc: '闪一点点光', price: 45 },
  { id: 'hat-crown', cat: 'hat', name: '小皇冠', desc: '给努力的自己', price: 90 },
  { id: 'badge-star', cat: 'badge', name: '进步星', desc: '每次进步都算数', price: 20 },
  { id: 'badge-keep', cat: 'badge', name: '坚持者', desc: '连续努力的证明', price: 40 },
  { id: 'badge-hero', cat: 'badge', name: '错题克星', desc: '把错题一个个打败', price: 70 },
  { id: 'badge-math', cat: 'badge', name: '数学小达人', desc: '闪闪发光的成就', price: 100 }
];
var CHEERS = [
  '又往前走了一小步，真的很棒。',
  '今天的努力，会变成明天的底气。',
  '错题不是拦路虎，是升级的小关卡。',
  '你已经比昨天的自己更厉害啦。',
  '慢慢来，稳稳赢，你一直在进步。',
  '认真做完这一轮，就是今天的胜利。',
  '别急，聪明的人也会慢慢积累。',
  '再坚持一下，你喜欢的样子正在长出来。'
];

/* ---------- 做完就夸：鼓励话语 + 插画 ---------- */
var CHEER_ART = {
  star: 'assets/cheer/star.svg',
  rainbow: 'assets/cheer/rainbow.svg',
  hug: 'assets/cheer/hug.svg',
  trophy: 'assets/cheer/trophy.svg',
  crown: 'assets/cheer/crown.svg',
  mountain: 'assets/cheer/mountain.svg',
  sunflower: 'assets/cheer/sunflower.svg'
};
var CHEER_RIGHT = [
  '这一题你是真的想明白了，思路清清楚楚。',
  '对了！基础又稳了一块，这种积累最管用。',
  '答对的感觉很好吧？这是你一步步算出来的。',
  '你不是靠猜，是靠自己的推理拿下的。',
  '很好，这题被你拿下了，信心又多一点点。',
  '这一步走得很稳，给自己记一颗小星星。',
  '你看，你完全有能力把它做对。',
  '认真审题再加上会的方法，就是这个结果。',
  '又亮了一格，你的数学地图在慢慢点亮。',
  '稳稳答对，今天的你比昨天更扎实。',
  '这个答案漂亮，你的过程也很漂亮。',
  '做得好！保持这个节奏就对了。'
];
var CHEER_WRONG = [
  '没关系，这题只是帮你找到了一个要升级的小关卡。',
  '错在这里不丢人，弄明白之后它就是你的了。',
  '先看看解析，你一定能看懂——看懂就是进步。',
  '这个小坑好多人都踩过，我们一起把它填平。',
  '答错不是退步，是告诉你下一步该练什么。',
  '今天的错题，就是明天的送分题。',
  '别急，你已经很认真了，认真的人会越来越顺。',
  '把这一题收进错题本，下次它就没那么难了。',
  '一次不算什么，我们看看它到底想考你什么。',
  '慢慢来，你正在把不会变成会，这最厉害。'
];
var CHEER_STREAK = {
  2: '连着两题都对了，状态正在升温哦。',
  3: '三连对！这个知识点已经被你拿稳啦。',
  5: '五连对！你现在势不可挡，真为你开心。'
};
var CHEER_FINISH = {
  perfect: '{name}，这一轮你全部拿下了！认真和实力都在，今天可以挺起胸脯啦。',
  great: '{name}，这一轮做得又稳又好，只差一点点就满分，保持这个节奏！',
  good: '{name}，大部分题都被你拿下了，剩下的几题就是下一次的突破口。',
  tough: '{name}，这一轮有点挑战，但你每一题都认真做完了，这本身就很了不起。',
  zero: '{name}，今天先把题目看懂就是胜利，你已经迈出了第一步。'
};
function hashPick(list, seed) {
  if (!list || !list.length) return '';
  var s = String(seed === undefined || seed === null ? '' : seed);
  var h = 0;
  for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return list[Math.abs(h) % list.length];
}
function nameText(t) {
  var n = (activeUser && activeUser.name) ? activeUser.name : '宝贝';
  return String(t === undefined || t === null ? '' : t).replace(/\{name\}/g, n);
}
function cheerCard(o) {
  o = o || {};
  var art = CHEER_ART[o.art] || CHEER_ART.star;
  var cls = 'cheer-card' + (o.big ? ' big' : '') + (o.tone ? ' ' + o.tone : '');
  var sub = o.sub ? nameText(o.sub) : '';
  return '<div class="' + cls + '">' +
    '<div class="cheer-art"><img src="' + art + '" alt="" aria-hidden="true"></div>' +
    '<div class="cheer-copy"><span class="cheer-kicker">' + esc(o.kicker || '给自己点个赞') + '</span>' +
    '<div class="cheer-text">' + esc(nameText(o.text || CHEERS[0])) + '</div>' +
    (sub ? '<div class="cheer-sub">' + esc(sub) + '</div>' : '') + '</div></div>';
}
function tailStreak() {
  var rs = (session && session.results) || [];
  var n = 0;
  for (var i = rs.length - 1; i >= 0 && rs[i].correct; i--) n++;
  return n;
}
function cheerForQuestion(q, ok) {
  var r = recOf(q.id);
  var run = tailStreak();
  var pt = pointStats[pointOf(q)] || { streak: 0 };
  if (ok) {
    if (session.mode === 'target' && (pt.streak || 0) >= 3) {
      return cheerCard({ art: 'mountain', tone: 'ok', kicker: '三连对 · 已掌握',
        text: '这个知识点连对 3 次，正式放进你的「复习档案」啦！', sub: '以前做错的地方，现在是你的强项。' });
    }
    if (run >= 5) return cheerCard({ art: 'crown', tone: 'ok', kicker: '状态爆棚', text: CHEER_STREAK[5], sub: '连对 ' + run + ' 题，继续保持！' });
    if (run === 4) return cheerCard({ art: 'rainbow', tone: 'ok', kicker: '四连对', text: '连对 4 题啦，你的节奏越来越稳。', sub: '再来一题就五连对了！' });
    if (run === 3) return cheerCard({ art: 'rainbow', tone: 'ok', kicker: '三连对', text: CHEER_STREAK[3], sub: '连续答对 ' + run + ' 题。' });
    if (run === 2) return cheerCard({ art: 'rainbow', tone: 'ok', kicker: '渐入佳境', text: CHEER_STREAK[2], sub: '连续答对 ' + run + ' 题。' });
    if ((r.wrong || 0) > 0) return cheerCard({ art: 'star', tone: 'ok', kicker: '错题逆袭',
      text: '上次这里卡住你，这次你自己走通了——这才是真进步。', sub: '这道曾经做错的题，今天被你拿下了。' });
    if (session.mode === 'calc') return cheerCard({ art: 'star', tone: 'ok', kicker: '计算小能手',
      text: '计算又准又稳，基础这块你越来越有底气啦。', sub: '积分已入账 · 继续保持手感。' });
    return cheerCard({ art: 'star', tone: 'ok', kicker: '答对啦',
      text: hashPick(CHEER_RIGHT, q.id + ':' + session.results.length), sub: '积分已入账 · 这一步算数。' });
  }
  var wrongRun = 0;
  var rs = session.results || [];
  for (var i = rs.length - 1; i >= 0 && !rs[i].correct; i--) wrongRun++;
  if (wrongRun >= 2) return cheerCard({ art: 'hug', tone: 'no', kicker: '放慢一点也没关系',
    text: '连着两题有点难，先深呼吸。我们放慢速度，一题一题来。', sub: '难题不是用来否定你的，是用来升级的。' });
  if ((r.wrong || 0) >= 2) return cheerCard({ art: 'hug', tone: 'no', kicker: '又见面了，老朋友',
    text: '这道错题又来了，说明它值得我们再看一眼。看懂它，你就又强了一点。', sub: '它已经收在错题本里，跑不掉啦。' });
  return cheerCard({ art: 'hug', tone: 'no', kicker: '找到升级点',
    text: hashPick(CHEER_WRONG, q.id + ':' + session.results.length), sub: '已收进错题本，下次我们把它拿下。' });
}
function cheerForFinish(s) {
  var right = s.results.filter(function (x) { return x.correct; }).length;
  var total = s.results.length;
  var acc = total ? Math.round(right / total * 100) : 0;
  var kind = !total ? 'zero' : (acc === 100 ? 'perfect' : (acc >= 80 ? 'great' : (acc >= 60 ? 'good' : 'tough')));
  var art = kind === 'perfect' ? 'crown' : (kind === 'great' ? 'trophy' : (kind === 'good' ? 'star' : 'hug'));
  var text = CHEER_FINISH[kind];
  var subs = [];
  if (s.newMastered && s.newMastered.length) subs.push('有 ' + s.newMastered.length + ' 道题被你彻底攻克，已放进复习档案');
  var todayCount = studyLog.filter(function (x) { return new Date(x.time).toDateString() === new Date().toDateString(); }).length;
  var goalReached = rewards.dailyAwarded === new Date().toDateString();
  if (goalReached) subs.push('今天的刷题目标也完成了，说到做到，超棒');
  if (!subs.length) subs.push(total ? '认真做完这一轮，就是今天的胜利' : '点一下「开始刷题」，我们马上开始');
  return cheerCard({ art: art, big: true, tone: (acc >= 60 ? 'ok' : 'no'),
    kicker: kind === 'perfect' ? '满分时刻' : (kind === 'great' ? '表现很稳' : (kind === 'good' ? '继续向前' : (kind === 'zero' ? '准备好了吗' : '给你鼓掌'))),
    text: text, sub: subs.join(' · ') });
}

function load(key, fallback) {
  try {
    var raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (e) { return fallback; }
}
function saveRaw(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { toast('保存失败：本地存储空间不足'); }
  if (window.MathBankCloud && window.MathBankCloud.markDirty) window.MathBankCloud.markDirty(key);
}
var USER_KEY_FIELDS = {};
USER_KEY_FIELDS[STORE_P] = 'progress';
USER_KEY_FIELDS[STORE_S] = 'settings';
USER_KEY_FIELDS[STORE_PT] = 'pointStats';
USER_KEY_FIELDS[STORE_LOG] = 'studyLog';
USER_KEY_FIELDS[STORE_REWARDS] = 'rewards';
USER_KEY_FIELDS[STORE_NOTES] = 'teacherNotes';
function save(key, value) {
  var field = USER_KEY_FIELDS[key];
  if (field && slot) { slot[field] = value; persistSlot(); return; }
  saveRaw(key, value);
}
function downloadText(filename, text, mime) {
  try {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    if (document.body && document.body.appendChild) document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try { if (a.parentNode) a.parentNode.removeChild(a); URL.revokeObjectURL(a.href); } catch (e) {}
    }, 1000);
  } catch (e) { toast('导出失败：浏览器不支持下载'); }
}
function addPointsToCtx(ctx, n, reason) {
  ctx.rewards.points = Math.max(0, (ctx.rewards.points || 0) + n);
  ctx.rewards.history = ctx.rewards.history || [];
  ctx.rewards.history.unshift({ n: n, reason: reason, time: Date.now() });
  ctx.rewards.history = ctx.rewards.history.slice(0, 50);
  persistSlot();
  if (activeUser && ctx.uid === activeUser.id) {
    var pill = document.getElementById('pointsPill');
    if (pill) pill.textContent = '积分 ' + ctx.rewards.points;
  }
}
function esc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function toast(msg) {
  var el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(function () { el.classList.remove('show'); }, 2300);
}
function chapterOf(q) {
  return CHAPTERS.find(function (c) { return c.id === q.chapterId; }) || { id: q.chapterId, grade: '', name: q.chapterId };
}
function gradeOf(q) { return chapterOf(q).grade; }
function gradeName(gid) {
  var g = GRADES.find(function (x) { return x.id === gid; });
  return g ? g.name : gid;
}
function activeQuestions() {
  var mode = sourceMode();
  var arr = questions.filter(function (q) {
    if (settings.grades.indexOf(gradeOf(q)) === -1) return false;
    if (q.ownerId && (!activeUser || q.ownerId !== activeUser.id)) return false;
    if (mode === 'real' && !isRealQuestion(q)) return false;
    return true;
  });
  if (mode === 'realFirst') arr.sort(function (a, b) { return (isExample(a) ? 1 : 0) - (isExample(b) ? 1 : 0); });
  return arr;
}
function recOf(qid) {
  return progress[qid] || { wrong: 0, right: 0, streak: 0, mastered: false, lastWrong: 0, lastRight: 0 };
}
function isWrong(q) { var r = recOf(q.id); return r.wrong > 0 && !r.mastered; }
function isKey(q) { var r = recOf(q.id); return !!((r.wrong >= 2 || r.starred) && !r.mastered); }
function wrongList() {
  return activeQuestions().filter(isWrong).sort(function (a, b) { return recOf(b.id).wrong - recOf(a.id).wrong; });
}
function keyList() {
  return activeQuestions().filter(isKey).sort(function (a, b) { return recOf(b.id).wrong - recOf(a.id).wrong; });
}
function masteredList() {
  return activeQuestions().filter(function (q) { return recOf(q.id).mastered; });
}
function childNameById(uid) {
  var u = accounts.list.find(function (x) { return x.id === uid; });
  return u ? u.name : '宝贝';
}
function childCtx(uid) {
  var s = ensureUserSlot(uid);
  return {
    uid: uid, name: childNameById(uid), slot: s, progress: s.progress,
    settings: s.settings, pointStats: s.pointStats, studyLog: s.studyLog,
    rewards: s.rewards, teacherNotes: s.teacherNotes
  };
}
function dashboardCtx() {
  var uid = (viewUid && userData[viewUid]) ? viewUid : (activeUser ? activeUser.id : '__guest__');
  return childCtx(uid);
}
function questionsForCtx(ctx) {
  return questions.filter(function (q) {
    if (ctx.settings.grades.indexOf(gradeOf(q)) === -1) return false;
    if (q.ownerId && q.ownerId !== ctx.uid) return false;
    return true;
  });
}
function recInCtx(ctx, qid) {
  return ctx.progress[qid] || { wrong: 0, right: 0, streak: 0, mastered: false, lastWrong: 0, lastRight: 0 };
}
function wrongListForCtx(ctx) {
  return questionsForCtx(ctx).filter(function (q) {
    var r = recInCtx(ctx, q.id);
    return r.wrong > 0 && !r.mastered;
  }).sort(function (a, b) { return recInCtx(ctx, b.id).wrong - recInCtx(ctx, a.id).wrong; });
}
function ctxStats(ctx) {
  var pool = questionsForCtx(ctx);
  var total = 0, correct = 0, wrongQs = [], keyQs = [], photo = 0, mastered = 0;
  pool.forEach(function (q) {
    var r = recInCtx(ctx, q.id);
    total += (r.right || 0) + (r.wrong || 0);
    correct += r.right || 0;
    if (r.wrong > 0 && !r.mastered) wrongQs.push(q);
    if ((r.wrong >= 2 || r.starred) && !r.mastered) keyQs.push(q);
    if (q.type === 'image') photo++;
    if (r.mastered) mastered++;
  });
  var today = new Date().toDateString();
  var todayCount = ctx.studyLog.filter(function (x) { return new Date(x.time).toDateString() === today; }).length;
  var last7 = [];
  for (var i = 6; i >= 0; i--) {
    var d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    var key = d.toDateString();
    last7.push({ label: (d.getMonth() + 1) + '/' + d.getDate(), count: ctx.studyLog.filter(function (x) { return new Date(x.time).toDateString() === key; }).length });
  }
  var lastTime = ctx.studyLog.length ? ctx.studyLog[ctx.studyLog.length - 1].time : 0;
  return {
    name: ctx.name, pool: pool, total: total, correct: correct, today: todayCount,
    accuracy: total ? Math.round(correct / total * 100) : 0,
    wrong: wrongQs, key: keyQs, photo: photo, mastered: mastered,
    last7: last7, lastTime: lastTime, points: ctx.rewards.points || 0
  };
}
function pointOf(q) { return q.point || '未分类'; }
function normalizeAnswer(s) {
  return String(s === undefined || s === null ? '' : s).trim().toLowerCase()
    .replace(/\s+/g, '').replace(/[，]/g, ',').replace(/。/g, '').replace(/．/g, '.');
}
function answerMatches(input, answer) {
  var a = normalizeAnswer(input);
  var opts = String(answer).split(/[\/或、;；]/);
  return opts.some(function (o) { return normalizeAnswer(o) === a; });
}
function shuffle(arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function diffLabel(d) { return ['', '基础', '提升', '挑战'][d] || '基础'; }
function dateStr(ts) {
  if (!ts) return '—';
  var d = new Date(ts);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function addPoints(n, reason) {
  rewards.points = Math.max(0, (rewards.points || 0) + n);
  rewards.history = rewards.history || [];
  rewards.history.unshift({ n: n, reason: reason, time: Date.now() });
  rewards.history = rewards.history.slice(0, 50);
  save(STORE_REWARDS, rewards);
  var pill = document.getElementById('pointsPill');
  if (pill) pill.textContent = '积分 ' + rewards.points;
}
function cheer(text) {
  return '<div class="cheer"><div class="cheer-title">给自己点个赞</div>' + esc(text || CHEERS[Math.floor(Math.random() * CHEERS.length)]) + '</div>';
}

/* ---------- 顶栏孩子切换 ---------- */
var kidMenuOpen = false;
var kidForm = null;
var viewUid = null;
var wrongFilter = {
  grade: 'all', chapter: 'all', point: 'all', type: 'all', minWrong: '1',
  onlyKey: false, onlyStar: false, onlyPhoto: false, keyword: '', sort: 'wrong', withAnswer: false
};
var mapView = { scope: 'all', limit: '12', selected: null };
function currentName() {
  return activeUser ? activeUser.name : '宝贝';
}
function ensureDefaultChild() {
  if (!accounts.list.length) {
    var u = { id: newUid(), name: '宝贝', createdAt: Date.now() };
    accounts.list.push(u);
    accounts.activeId = u.id;
    saveRaw(STORE_USERS, accounts);
  }
  if (!activeUser) {
    activeUser = accounts.list.find(function (x) { return x.id === accounts.activeId; }) || accounts.list[0];
    accounts.activeId = activeUser.id;
    saveRaw(STORE_USERS, accounts);
  }
  slot = ensureUserSlot(activeUser.id);
  persistSlot();
  progress = slot.progress; settings = slot.settings; pointStats = slot.pointStats;
  studyLog = slot.studyLog; rewards = slot.rewards; teacherNotes = slot.teacherNotes;
}
function switchChild(uid) {
  var u = accounts.list.find(function (x) { return x.id === uid; });
  if (!u) return;
  kidForm = null;
  if (activeUser && u.id === activeUser.id) { kidMenuOpen = false; renderKidSwitcher(); return; }
  activeUser = u;
  accounts.activeId = u.id;
  viewUid = u.id;
  saveRaw(STORE_USERS, accounts);
  slot = ensureUserSlot(u.id);
  persistSlot();
  progress = slot.progress; settings = slot.settings; pointStats = slot.pointStats;
  studyLog = slot.studyLog; rewards = slot.rewards; teacherNotes = slot.teacherNotes;
  session = null; photoDrafts = []; kidMenuOpen = false;
  currentPage = role === 'parent' ? 'parent' : (role === 'teacher' ? 'teacher' : 'home');
  render();
  toast('已切换到 ' + u.name);
}
function focusKidInput() {
  var inp = document.getElementById('kidNameInput');
  if (inp && inp.focus) inp.focus();
}
function addChild() {
  kidForm = { mode: 'add', value: '' };
  kidMenuOpen = true;
  renderKidSwitcher();
  focusKidInput();
}
function startRename(uid) {
  var u = accounts.list.find(function (x) { return x.id === uid; });
  if (!u) return;
  kidForm = { mode: 'rename', uid: uid, value: u.name };
  kidMenuOpen = true;
  renderKidSwitcher();
  focusKidInput();
}
function cancelKidForm() { kidForm = null; renderKidSwitcher(); }
function saveKidForm() {
  if (!kidForm) return;
  var name = String(kidForm.value || '').trim().slice(0, 16);
  if (!name) { toast('请输入孩子名字'); return; }
  if (kidForm.mode === 'add') {
    var u = { id: newUid(), name: name, createdAt: Date.now() };
    accounts.list.push(u);
    saveRaw(STORE_USERS, accounts);
    kidForm = null;
    switchChild(u.id);
    toast('已添加孩子：' + name);
  } else {
    var target = accounts.list.find(function (x) { return x.id === kidForm.uid; });
    if (!target) { kidForm = null; renderKidSwitcher(); return; }
    target.name = name;
    saveRaw(STORE_USERS, accounts);
    kidForm = null;
    kidMenuOpen = false;
    render();
    toast('名字已更新为：' + name);
  }
}
function renderKidSwitcher() {
  var box = document.getElementById('kidSwitcher');
  if (!box) return;
  var open = !!kidMenuOpen;
  var cur = currentName();
  var html = '<button class="kid-trigger" data-act="kid-toggle">' +
    '<span class="kid-avatar">' + esc(cur.charAt(0)) + '</span>' +
    '<span class="kid-name">' + esc(cur) + '</span>' +
    '<span class="kid-caret">' + (open ? '▴' : '▾') + '</span></button>';
  if (open) {
    html += '<div class="kid-menu">' + accounts.list.map(function (u) {
      var on = activeUser && u.id === activeUser.id;
      if (kidForm && kidForm.mode === 'rename' && kidForm.uid === u.id) {
        return '<div class="kid-form"><input type="text" id="kidNameInput" maxlength="16" value="' + esc(kidForm.value) + '">' +
          '<div class="row"><button class="btn btn-sm btn-primary" data-act="kid-form-save">保存</button>' +
          '<button class="btn btn-sm" data-act="kid-form-cancel">取消</button></div></div>';
      }
      return '<div class="kid-option' + (on ? ' on' : '') + '">' +
        '<button class="kid-select" data-act="kid-select" data-id="' + esc(u.id) + '">' +
        '<span class="kid-avatar sm">' + esc(u.name.charAt(0)) + '</span>' +
        '<span class="kid-label">' + esc(u.name) + '</span>' +
        (on ? '<span class="kid-check">✓</span>' : '') + '</button>' +
        '<button class="kid-edit" data-act="kid-rename" data-id="' + esc(u.id) + '" title="修改名字">✎</button></div>';
    }).join('');
    if (kidForm && kidForm.mode === 'add') {
      html += '<div class="kid-form"><input type="text" id="kidNameInput" maxlength="16" placeholder="输入孩子名字" value="' + esc(kidForm.value) + '">' +
        '<div class="row"><button class="btn btn-sm btn-primary" data-act="kid-form-save">添加</button>' +
        '<button class="btn btn-sm" data-act="kid-form-cancel">取消</button></div></div>';
    } else {
      html += '<button class="kid-add" data-act="kid-add">＋ 添加孩子</button>';
    }
    html += '</div>';
  }
  box.innerHTML = html;
}

function roleAllowed(page, r) {
  var btn = document.querySelector('.nav-item[data-page="' + page + '"]');
  if (!btn) return true;
  return (btn.getAttribute('data-roles') || '').split(',').indexOf(r) !== -1;
}
function compressImage(file, maxSize, quality) {
  return new Promise(function (resolve, reject) {
    var reader = new FileReader();
    reader.onerror = function () { reject(new Error('读取失败')); };
    reader.onload = function () {
      var img = new Image();
      img.onerror = function () { reject(new Error('图片无法打开')); };
      img.onload = function () {
        var w = img.width, h = img.height;
        var scale = Math.min(1, maxSize / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * scale)), chh = Math.max(1, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = cw; canvas.height = chh;
        var ctx2 = canvas.getContext('2d');
        ctx2.fillStyle = '#fff';
        ctx2.fillRect(0, 0, cw, chh);
        ctx2.drawImage(img, 0, 0, cw, chh);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
function avatarSvg() {
  var eq = rewards.equipped || {};
  var bgItem = SHOP_ITEMS.find(function (i) { return i.id === eq.bg; });
  var bg = bgItem ? bgItem.color : '#dcecff';
  var hat = eq.hat || '', badge = eq.badge || '';
  var hatSvg = '';
  if (hat === 'hat-bow') {
    hatSvg = '<path d="M60 42 Q44 28 46 48 Q48 62 64 52 Z" fill="#ff7a9c"/><path d="M92 42 Q108 28 106 48 Q104 62 88 52 Z" fill="#ff7a9c"/><circle cx="78" cy="47" r="6" fill="#e84e79"/>';
  } else if (hat === 'hat-beret') {
    hatSvg = '<path d="M48 46 Q78 18 108 46 Q90 58 48 46 Z" fill="#7a5fc9"/><circle cx="88" cy="30" r="5" fill="#7a5fc9"/>';
  } else if (hat === 'hat-clip') {
    hatSvg = '<path d="M96 42 l5 9 10 1 -8 7 2 10 -9-5 -9 5 2-10 -8-7 10-1 Z" fill="#ffc94a"/>';
  } else if (hat === 'hat-crown') {
    hatSvg = '<path d="M52 48 L56 26 L68 38 L78 20 L88 38 L100 26 L104 48 Z" fill="#f3c33d"/><rect x="52" y="46" width="52" height="8" rx="3" fill="#e0a91f"/>';
  }
  var badgeSvg = '';
  if (badge) {
    var b = SHOP_ITEMS.find(function (i) { return i.id === badge; });
    badgeSvg = '<circle cx="132" cy="150" r="18" fill="#fff" stroke="#f3c33d" stroke-width="3"/><text x="132" y="156" text-anchor="middle" font-size="14" fill="#b7791f">' + esc(b ? b.name.charAt(0) : '星') + '</text>';
  }
  return '<svg viewBox="0 0 190 210" role="img" aria-label="我的形象">' +
    '<rect x="0" y="0" width="190" height="210" rx="16" fill="' + esc(bg) + '"/>' +
    '<circle cx="95" cy="82" r="40" fill="#4a3b3f"/>' +
    '<circle cx="95" cy="90" r="34" fill="#ffd9c7"/>' +
    '<path d="M55 88 Q50 54 95 52 Q140 54 135 88 Q120 68 95 68 Q70 68 55 88 Z" fill="#4a3b3f"/>' +
    '<circle cx="83" cy="92" r="3" fill="#3d3436"/><circle cx="107" cy="92" r="3" fill="#3d3436"/>' +
    '<path d="M88 105 Q95 111 102 105" fill="none" stroke="#d96b7d" stroke-width="2.5" stroke-linecap="round"/>' +
    '<path d="M62 210 Q62 152 95 152 Q128 152 128 210 Z" fill="#7aa7f5"/>' +
    '<path d="M95 152 L95 210" stroke="#5b87d6" stroke-width="2"/>' +
    hatSvg + badgeSvg + '</svg>';
}

function renderGradeChips() {
  var box = document.getElementById('gradeChips');
  box.innerHTML = GRADES.map(function (g) {
    return '<button class="chip ' + (settings.grades.indexOf(g.id) !== -1 ? 'on' : '') + '" data-grade="' + g.id + '">' + g.name.replace('年级', '') + '</button>';
  }).join('');
}
function setPage(page) {
  if (PAGE_TITLE[page]) currentPage = page;
  render();
  window.scrollTo(0, 0);
}
function render() {
  if (cameraState.active && currentPage !== 'photo') stopCamera();
  if (!roleAllowed(currentPage, role)) currentPage = role === 'parent' ? 'parent' : (role === 'teacher' ? 'teacher' : 'home');
  document.getElementById('pageTitle').textContent = PAGE_TITLE[currentPage] || '学习面板';
  document.querySelectorAll('.nav-item[data-page]').forEach(function (b) {
    var allowed = roleAllowed(b.getAttribute('data-page'), role);
    b.hidden = !allowed;
    b.classList.toggle('active', allowed && b.getAttribute('data-page') === currentPage);
  });
  document.querySelectorAll('#roleSwitch [data-role]').forEach(function (b) {
    b.classList.toggle('on', b.getAttribute('data-role') === role);
  });
  var pill = document.getElementById('pointsPill');
  if (pill) { pill.textContent = '积分 ' + (rewards.points || 0); pill.hidden = role !== 'child'; }
  var footRole = document.getElementById('footRole');
  if (footRole) footRole.textContent = '当前视图：' + ({ child: '孩子', parent: '家长', teacher: '老师' }[role] || role);
  renderKidSwitcher();
  document.getElementById('navWrong').textContent = wrongList().length;
  document.getElementById('footCount').textContent = '题库 ' + activeQuestions().length + ' 题（共 ' + questions.length + ' 题）';
  renderGradeChips();
  var app = document.getElementById('app');
  var html = '';
  switch (currentPage) {
    case 'home': html = pageHome(); break;
    case 'practice': html = pagePractice(); break;
    case 'wrong': html = pageWrong(); break;
    case 'knowledge': html = pageKnowledge(); break;
    case 'target': html = pageTarget(); break;
    case 'calc': html = pageCalc(); break;
    case 'key': html = pageKey(); break;
    case 'archive': html = pageArchive(); break;
    case 'stats': html = pageStats(); break;
    case 'bank': html = pageBank(); break;
    case 'photo': html = pagePhoto(); break;
    case 'duel': html = pageDuel(); break;
    case 'rewards': html = pageRewards(); break;
    case 'parent': html = pageParent(); break;
    case 'teacher': html = pageTeacher(); break;
    case 'guide': html = pageGuide(); break;
    case 'session': html = pageSession(); break;
  }
  app.innerHTML = html;
  attachCameraPreview();
}
function metric(label, value, note, color) {
  return '<div class="metric ' + (color || '') + '"><div class="metric-label">' + label + '</div><div class="metric-value">' + value + '</div><div class="metric-note">' + (note || '') + '</div></div>';
}
function pointBars(list, limit) {
  var map = {};
  list.forEach(function (q) { map[pointOf(q)] = (map[pointOf(q)] || 0) + recOf(q.id).wrong; });
  var arr = Object.keys(map).map(function (k) { return [k, map[k]]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, limit || 5);
  if (!arr.length) return '<div class="empty small">暂无数据，先去刷几道题吧。</div>';
  var max = arr[0][1];
  return arr.map(function (x) {
    return '<div class="bar-item"><span>' + esc(x[0]) + '</span><div class="bar-track"><i style="width:' + Math.round(x[1] / max * 100) + '%"></i></div><span class="bar-num">' + x[1] + ' 次</span></div>';
  }).join('');
}
function pageHome() {
  if (role === 'parent') return '<div class="card"><div class="card-head"><div><div class="card-title">家长视图</div><div class="card-sub">这里可以看到整体学习情况和错题照片</div></div><button class="btn btn-primary" data-act="goto-parent">进入家长看板</button></div>' + cheer('孩子的每一点进步，都值得被看见。') + '</div>';
  if (role === 'teacher') return '<div class="card"><div class="card-head"><div><div class="card-title">老师视图</div><div class="card-sub">按知识点查看高频错题，方便课堂重点讲解</div></div><button class="btn btn-primary" data-act="goto-teacher">进入老师看板</button></div>' + cheer('把常错点讲透，提升会更明显。') + '</div>';
  var pool = activeQuestions();
  var totalAttempts = 0, correct = 0;
  pool.forEach(function (q) { var r = recOf(q.id); totalAttempts += (r.right || 0) + (r.wrong || 0); correct += r.right || 0; });
  var today = new Date().toDateString();
  var todayCount = studyLog.filter(function (x) { return new Date(x.time).toDateString() === today; }).length;
  var accuracy = totalAttempts ? Math.round(correct / totalAttempts * 100) : 0;
  var goal = Math.min(100, Math.round(todayCount / (settings.dailyGoal || 20) * 100));
  return '' +
    '<div class="card"><div class="card-head"><div><div class="card-title">今天也来进步一点点</div><div class="card-sub">当前已选 ' + settings.grades.length + ' 个年级 · 共 ' + pool.length + ' 道可用题</div></div><button class="btn btn-primary" data-act="goto-practice">开始刷题</button></div>' +
    '<div class="grid grid-4">' +
      metric('今日已刷', todayCount + ' 题', '目标 ' + (settings.dailyGoal || 20) + ' 题', 'blue') +
      metric('累计正确率', accuracy + '%', '共 ' + totalAttempts + ' 次作答', 'green') +
      metric('待复习错题', wrongList().length + ' 题', '其中高频 ' + keyList().length + ' 题', 'red') +
      metric('已归档掌握', masteredList().length + ' 题', '连续答对后归入复习档案', 'amber') +
    '</div>' +
    '<div class="hr"></div><div class="small muted">今日目标进度</div><div class="progress-line" style="margin-top:8px"><i style="width:' + goal + '%"></i></div>' +
    cheerCard({ art: goal >= 100 ? 'sunflower' : 'star', kicker: goal >= 100 ? '今日目标达成' : '今天的小鼓励',
      text: goal >= 100 ? '{name}，今天的目标已经完成啦，这份说到做到特别棒。' : hashPick(CHEERS, new Date().toDateString()),
      sub: '每做对一题，信心就多亮一格。' }) +
    '</div>' +
    '<div class="grid grid-2">' +
      '<div class="card"><div class="card-head"><div class="card-title">快速入口</div></div>' +
      '<div class="row"><button class="btn btn-primary" data-act="goto-practice">按章节刷题</button><button class="btn" data-act="goto-calc">计算专项</button><button class="btn" data-act="goto-target">全部常错题测试</button><button class="btn" data-act="goto-knowledge">知识点图谱</button><button class="btn" data-act="goto-key">期中期末重点</button><button class="btn" data-act="goto-stats">查看学习数据</button></div>' +
      '<div class="notice" style="margin-top:16px">学习闭环：刷题 → 错题自动收集 → 定向测试 → 连续答对归档 → 薄弱点回炉。错题达到 2 次会自动进入期中期末重点复习题库。</div>' +
      '</div>' +
      '<div class="card"><div class="card-head"><div class="card-title">最需要加强的知识点</div><span class="card-sub">按错误次数排序</span></div>' + pointBars(wrongList(), 5) + '</div>' +
    '</div>';
}
function pagePractice() {
  var pool = activeQuestions();
  if (!pool.length) return '<div class="card empty"><div class="empty-title">当前没有可用题目</div>请在右上角勾选至少一个年级，或到题库管理导入题目。</div>';
  var chapters = CHAPTERS.filter(function (c) { return settings.grades.indexOf(c.grade) !== -1; });
  return '' +
    '<div class="card"><div class="card-head"><div><div class="card-title">刷题设置</div><div class="card-sub">按年级、章节、题型和难度自由组合</div></div></div>' +
    '<div class="row">' +
      '<label class="field">章节<select id="fChapter"><option value="all">全部章节</option>' + chapters.map(function (c) { return '<option value="' + c.id + '">' + c.name + '</option>'; }).join('') + '</select></label>' +
      '<label class="field">题型<select id="fType"><option value="all">全部题型</option><option value="choice">选择题</option><option value="fill">填空题</option><option value="solve">解答题</option></select></label>' +
      '<label class="field">难度<select id="fDiff"><option value="all">全部难度</option><option value="1">基础</option><option value="2">提升</option><option value="3">挑战</option></select></label>' +
      '<label class="field">题量<select id="fCount"><option value="10">10 题</option><option value="20" selected>20 题</option><option value="30">30 题</option><option value="999">全部</option></select></label>' +
      '<label class="field">顺序<select id="fOrder"><option value="random">随机</option><option value="seq">按章节顺序</option></select></label>' +
    '</div>' +
    '<div class="hr"></div><div class="row"><button class="btn btn-primary" data-act="start-practice">开始刷题</button><span class="card-sub">解答题采用自主判分：先对照答案，再选择“答对/答错”。</span></div>' +
    '</div>';
}

/* ---------- 摄像头拍照（桌面 / 手机通用） ---------- */
var cameraState = { active: false, stream: null, error: '', starting: false, mode: '' };
function stopCamera() {
  if (cameraState.stream) {
    try { (cameraState.stream.getTracks() || []).forEach(function (t) { t.stop(); }); } catch (e) {}
  }
  cameraState.stream = null;
  cameraState.active = false;
  cameraState.starting = false;
}
function attachCameraPreview() {
  if (!cameraState.active || !cameraState.stream || currentPage !== 'photo') return;
  var v = document.getElementById('cameraPreview');
  if (!v) return;
  try {
    if (v.srcObject !== cameraState.stream) v.srcObject = cameraState.stream;
    if (v.play) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
  } catch (e) {}
}
function startCamera() {
  if (cameraState.active) return;
  var md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) {
    cameraState.error = '这个地址不能调用摄像头。电脑请用 start-server.bat 打开 localhost 版，或直接访问 https 线上版；也可以点“从相册 / 文件选择”。';
    render();
    toast(cameraState.error);
    return;
  }
  cameraState.starting = true;
  cameraState.error = '';
  render();
  md.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
    .then(function (stream) {
      cameraState.stream = stream;
      cameraState.active = true;
      cameraState.starting = false;
      cameraState.mode = 'live';
      render();
      attachCameraPreview();
      toast('摄像头已打开，对准题目后点“拍下这一张”');
    })
    .catch(function (err) {
      cameraState.starting = false;
      var name = err && err.name;
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        cameraState.error = '摄像头权限被拒绝，请在浏览器地址栏的站点权限里允许摄像头后重试。';
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        cameraState.error = '没有检测到摄像头，请检查设备连接，或改用“从相册 / 文件选择”。';
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        cameraState.error = '摄像头被其他程序占用，关掉其他视频软件后重试。';
      } else {
        cameraState.error = '无法打开摄像头：' + (err && err.message ? err.message : '未知原因') + '。可改用“从相册 / 文件选择”。';
      }
      render();
      toast(cameraState.error);
    });
}
function captureCamera() {
  var v = document.getElementById('cameraPreview');
  if (cameraState.active && (!v || !v.videoWidth)) { toast('画面还没准备好，稍等一下再拍'); return; }
  var canvas = document.createElement('canvas');
  var w = v.videoWidth, h = v.videoHeight;
  var scale = Math.min(1, 1400 / Math.max(w, h));
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  var c2 = canvas.getContext('2d');
  c2.fillStyle = '#fff';
  c2.fillRect(0, 0, canvas.width, canvas.height);
  c2.drawImage(v, 0, 0, canvas.width, canvas.height);
  var data = canvas.toDataURL('image/jpeg', 0.72);
  photoDrafts.push({ data: data });
  render();
  attachCameraPreview();
  toast('已拍下一张，可继续拍或关闭摄像头');
}
function cameraNotice() {
  if (cameraState.error) return '<div class="notice camera-notice">' + esc(cameraState.error) + '</div>';
  return '';
}

function pagePhoto() {
  var chapterOpts = CHAPTERS.filter(function (c) { return settings.grades.indexOf(c.grade) !== -1; });
  var cameraHtml = cameraState.active ?
    '<div class="camera-box"><video id="cameraPreview" class="camera-preview" autoplay playsinline muted></video>' +
      '<div class="row" style="margin-top:10px"><button class="btn btn-primary" data-act="camera-capture">拍下这一张</button>' +
      '<button class="btn" data-act="camera-close">关闭摄像头</button>' +
      '<span class="card-sub">拍好后可在下方继续填写题目信息</span></div></div>' :
    (cameraState.starting ? '<div class="notice">正在打开摄像头，请在浏览器提示里点“允许”…</div>' : '');
  return '' +
    '<div class="card"><div class="card-head"><div><div class="card-title">把试卷 / 作业错题拍进来</div><div class="card-sub">电脑可打开摄像头实时拍照，手机 / iPad 用系统相机；也可拖拽图片或选择文件</div></div></div>' +
      cameraNotice() +
      '<div class="drop-zone" id="dropZone"><div class="drop-zone-title">拖拽题目照片到这里</div><div>支持 JPG / PNG，自动压缩后保存在本机</div></div>' +
      cameraHtml +
      '<div class="row" style="margin-top:12px">' +
        (cameraState.active ? '' : '<button class="btn btn-primary" data-act="take-photo"' + (cameraState.starting ? ' disabled' : '') + '>打开摄像头拍照</button>') +
        '<button class="btn" data-act="take-photo-native">手机 / iPad 系统相机</button>' +
        '<button class="btn" data-act="pick-photo">从相册 / 文件选择</button>' +
        '<input type="file" id="cameraInput" accept="image/*" capture="environment" style="display:none"><input type="file" id="photoInput" accept="image/*" multiple style="display:none"></div>' +
      (photoDrafts.length ? '<div class="photo-thumbs">' + photoDrafts.map(function (d, i) { return '<div><img class="photo-thumb" src="' + esc(d.data) + '"><button class="btn btn-sm btn-danger" data-act="remove-photo" data-index="' + i + '">移除</button></div>'; }).join('') + '</div>' : '<div class="photo-note">还没有添加图片，先拍一张吧。</div>') +
    '</div>' +
    '<div class="card"><div class="card-head"><div class="card-title">题目信息</div><span class="card-sub">这些信息帮助后续按年级、章节和知识点复习</span></div>' +
      '<div class="row">' +
        '<label class="field">年级<select id="pGrade">' + GRADES.filter(function (g) { return settings.grades.indexOf(g.id) !== -1; }).map(function (g) { return '<option value="' + g.id + '">' + g.name + '</option>'; }).join('') + '</select></label>' +
        '<label class="field">章节<select id="pChapter">' + chapterOpts.map(function (c) { return '<option value="' + c.id + '">' + c.name + '</option>'; }).join('') + '</select></label>' +
        '<label class="field">知识点<input type="text" id="pPoint" placeholder="例如：有理数混合运算"></label>' +
        '<label class="field">错误次数<select id="pWrong"><option value="1">1 次</option><option value="2">2 次（进重点复习）</option><option value="3">3 次</option></select></label>' +
      '</div>' +
      '<div class="row" style="margin-top:12px">' +
        '<label class="field">来源试卷（可选）<input type="text" id="pSrc" placeholder="例如：七上期中卷"></label>' +
        '<label class="field">原卷题号（可选）<input type="text" id="pSrcNo" placeholder="例如：12"></label>' +
      '</div>' +
      '<div class="row" style="margin-top:12px">' +
        '<label class="field" style="flex:1;min-width:200px">题目说明（可选）<input type="text" id="pStem" placeholder="例如：期中卷第12题，忘记变号"></label>' +
        '<label class="field" style="flex:1;min-width:200px">参考答案（可选）<input type="text" id="pAnswer" placeholder="例如：x=3"></label>' +
      '</div>' +
      '<div class="field" style="width:100%;margin-top:12px">解析 / 提醒（可选）<textarea id="pAnalysis" placeholder="写给孩子或老师的提示"></textarea></div>' +
      '<div class="row" style="margin-top:14px"><button class="btn btn-primary" data-act="save-photos"' + (photoDrafts.length ? '' : ' disabled') + '>保存到错题本并进入测试库</button><span class="card-sub">图片题在测试时需要自己对照答案判断对错。</span></div>' +
    '</div>';
}

function pageDuel() {
  var names = (rewards.duelNames || ['我', '同桌']);
  return '<div class="card"><div class="card-head"><div><div class="card-title">同桌竞技</div><div class="card-sub">轮流答题比一比，轻松一点，也算认真练习</div></div></div>' +
    cheer('今天想和谁一起闯关？给对手起个有趣的名字吧。') +
    '<div class="row"><label class="field">我方名字<input type="text" id="duelA" value="' + esc(names[0]) + '"></label>' +
    '<label class="field">同桌名字<input type="text" id="duelB" value="' + esc(names[1]) + '"></label>' +
    '<label class="field">题源<select id="duelSource"><option value="wrong">常错题</option><option value="mixed">随机混合题</option></select></label>' +
    '<label class="field">题量<select id="duelCount"><option value="6">6 题</option><option value="10" selected>10 题</option><option value="14">14 题</option></select></label></div>' +
    '<div class="notice" style="margin-top:14px">竞技模式只记录双方得分，不写入正式错题本；正式错题请用“刷题中心”或“常错题定向测试”。</div>' +
    '<div class="row" style="margin-top:14px"><button class="btn btn-primary" data-act="start-duel">开始对战</button></div>' +
    '</div>';
}

function pageRewards() {
  var cats = [{ id: 'bg', name: '背景' }, { id: 'hat', name: '发饰' }, { id: 'badge', name: '徽章' }];
  return '<div class="card"><div class="card-head"><div><div class="card-title">我的小铺</div><div class="card-sub">用刷题赚来的积分，给自己的形象添点小装饰</div></div><div class="points-pill">可用积分 ' + (rewards.points || 0) + '</div></div>' +
    cheer('努力有回报，今天也要把自己打扮得亮亮的。') +
    '<div class="avatar-wrap"><div class="avatar-stage">' + avatarSvg() + '</div>' +
    '<div style="flex:1;min-width:260px">' + cats.map(function (c) {
      var items = SHOP_ITEMS.filter(function (i) { return i.cat === c.id; });
      return '<div style="margin-bottom:14px"><div class="card-title">' + c.name + '</div><div class="shop-grid">' + items.map(function (i) {
        var owned = (rewards.owned || []).indexOf(i.id) !== -1;
        var on = (rewards.equipped || {})[c.id] === i.id;
        var btn = on ? '<button class="btn btn-sm" disabled>使用中</button>' :
          (owned ? '<button class="btn btn-sm btn-primary" data-act="equip" data-id="' + i.id + '">使用</button>' :
            '<button class="btn btn-sm ' + (rewards.points >= i.price ? 'btn-green' : '') + '" data-act="buy" data-id="' + i.id + '">' + i.price + ' 积分兑换</button>');
        return '<div class="shop-item ' + (on ? 'on' : '') + '"><div class="shop-swatch" style="background:' + esc(i.color || '#f0f3f9') + '">' + (c.id === 'bg' ? '' : (c.id === 'hat' ? '帽' : '章')) + '</div>' +
          '<div class="shop-name">' + esc(i.name) + '</div><div class="shop-desc">' + esc(i.desc) + '</div><div class="shop-price">' + (owned ? '已拥有' : i.price + ' 积分') + '</div>' + btn + '</div>';
      }).join('') + '</div></div>';
    }).join('') + '</div></div></div>' +
    '<div class="card"><div class="card-head"><div class="card-title">积分记录</div></div>' +
    ((rewards.history || []).slice(0, 10).map(function (h) { return '<div class="stat-line"><span>' + esc(h.reason) + ' · ' + dateStr(h.time) + '</span><span>' + (h.n > 0 ? '+' : '') + h.n + '</span></div>'; }).join('') || '<div class="small muted">还没有积分记录，去刷几道题吧。</div>') +
    '</div>';
}

function miniBars(last7) {
  var max = Math.max.apply(null, last7.map(function (x) { return x.count; }).concat([1]));
  return '<div class="day-bars">' + last7.map(function (x) {
    return '<div class="day-bar"><div class="day-bar-track"><i style="height:' + Math.round(x.count / max * 100) + '%"></i></div><span>' + x.label + '</span></div>';
  }).join('') + '</div>';
}
function pointBarsCtx(ctx, list, limit) {
  var map = {};
  list.forEach(function (q) { map[pointOf(q)] = (map[pointOf(q)] || 0) + recInCtx(ctx, q.id).wrong; });
  var arr = Object.keys(map).map(function (k) { return [k, map[k]]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, limit || 5);
  if (!arr.length) return '<div class="empty small">暂无错题数据。</div>';
  var max = arr[0][1];
  return arr.map(function (x) {
    return '<div class="bar-item"><span>' + esc(x[0]) + '</span><div class="bar-track"><i style="width:' + Math.round(x[1] / max * 100) + '%"></i></div><span class="bar-num">' + x[1] + ' 次</span></div>';
  }).join('');
}
function recentRecords(ctx, limit) {
  return ctx.studyLog.slice(-(limit || 15)).reverse().map(function (x) {
    var q = questions.find(function (y) { return y.id === x.qid; });
    return '<div class="stat-line"><span>' + dateStr(x.time) + ' · ' + esc(q ? pointOf(q) : x.qid) + '（' + (x.mode === 'target' ? '定向' : (x.mode === 'duel' ? '竞技' : (x.mode === 'calc' ? '计算' : '普通'))) + '）</span>' +
      '<span style="color:' + (x.correct ? 'var(--green)' : 'var(--red)') + '">' + (x.correct ? '答对' : '答错') + '</span></div>';
  }).join('') || '<div class="small muted">暂无作答记录。</div>';
}
function childSelectHtml(ctx) {
  return '<label class="field" style="min-width:150px">查看孩子<select id="dashChild" data-act="dash-child">' +
    accounts.list.map(function (u) {
      return '<option value="' + esc(u.id) + '"' + (u.id === ctx.uid ? ' selected' : '') + '>' + esc(u.name) + '</option>';
    }).join('') + '</select></label>';
}
function pageParent() {
  var ctx = dashboardCtx();
  var st = ctxStats(ctx);
  var grades = ctx.settings.grades.map(gradeName).join('、') || '—';
  return '' +
    '<div class="card"><div class="card-head"><div><div class="card-title">家长看板 · ' + esc(st.name) + '</div><div class="card-sub">可切换查看每个孩子的学习情况，数据互不混淆</div></div>' + childSelectHtml(ctx) + '</div>' +
      '<div class="grid grid-4">' +
        metric('今日作答', st.today + ' 题', '目标 ' + (ctx.settings.dailyGoal || 20) + ' 题', 'blue') +
        metric('累计正确率', st.accuracy + '%', st.total + ' 次作答', 'green') +
        metric('待复习错题', st.wrong.length + ' 题', '照片题 ' + st.photo + ' 道', 'red') +
        metric('重点复习', st.key.length + ' 题', '错≥2次或标记重点', 'amber') +
      '</div>' +
      '<div class="notice" style="margin-top:14px">这里展示的是所选孩子的独立数据。想看别的孩子，请用上方“查看孩子”切换；顶栏姓名切换只改变当前操作身份。</div>' +
    '</div>' +
    '<div class="grid grid-2">' +
      '<div class="card"><div class="card-head"><div class="card-title">基本信息</div><span class="card-sub">孩子档案</span></div>' +
        '<div class="stat-line"><span>姓名</span><span>' + esc(st.name) + '</span></div>' +
        '<div class="stat-line"><span>建档时间</span><span>' + dateStr((accounts.list.find(function (u) { return u.id === ctx.uid; }) || {}).createdAt) + '</span></div>' +
        '<div class="stat-line"><span>当前年级</span><span>' + esc(grades) + '</span></div>' +
        '<div class="stat-line"><span>可用题目</span><span>' + st.pool.length + ' 题</span></div>' +
        '<div class="stat-line"><span>已掌握 / 已归档</span><span>' + st.mastered + ' 题</span></div>' +
        '<div class="stat-line"><span>当前积分</span><span>' + st.points + '</span></div>' +
        '<div class="stat-line"><span>最近作答</span><span>' + dateStr(st.lastTime) + '</span></div>' +
        '<div class="hr"></div><div class="row"><label class="field" style="min-width:150px">修改孩子名字<input type="text" id="dashRename" maxlength="16" value="' + esc(st.name) + '"></label>' +
        '<button class="btn btn-primary" data-act="dash-rename">保存名字</button></div>' +
      '</div>' +
      '<div class="card"><div class="card-head"><div class="card-title">学习使用情况</div><span class="card-sub">近 7 天作答次数</span></div>' +
        miniBars(st.last7) +
        '<div class="hr"></div><div class="small muted">薄弱知识点（按错误次数）</div>' + pointBarsCtx(ctx, st.wrong, 5) +
      '</div>' +
    '</div>' +
    '<div class="grid grid-2">' +
      '<div class="card"><div class="card-head"><div class="card-title">学习记录</div><span class="card-sub">最近 15 条</span></div>' + recentRecords(ctx, 15) +
        '<div class="hr"></div><div class="row"><button class="btn btn-sm" data-act="goto-stats">完整学习数据</button><button class="btn btn-sm" data-act="goto-wrong">查看错题本</button></div>' +
      '</div>' +
      '<div class="card"><div class="card-head"><div class="card-title">设置与权限</div></div>' +
        '<div class="row"><label class="field">每日目标<input type="number" id="setGoal" min="1" max="200" value="' + (ctx.settings.dailyGoal || 20) + '"></label><button class="btn btn-primary" data-act="save-goal">保存目标</button></div>' +
        '<div class="hr"></div><div class="row"><label class="field">家长密码<input type="text" id="pinParent" value="' + esc(pins.parent) + '"></label><label class="field">老师密码<input type="text" id="pinTeacher" value="' + esc(pins.teacher) + '"></label><button class="btn" data-act="save-pins">保存密码</button></div>' +
        '<div class="hr"></div><button class="btn btn-green" data-act="parent-award">给 ' + esc(st.name) + ' 奖励 10 积分</button>' +
        '<div class="small muted" style="margin-top:10px">口令仅用于本机视图保护，不是网络安全账号。</div>' +
      '</div>' +
    '</div>' +
    '<div class="card"><div class="card-head"><div><div class="card-title">照片错题</div><span class="card-sub">试卷和作业拍进来的题都在这里</span></div><button class="btn btn-sm" data-act="goto-photo">继续录入</button></div>' +
      (st.pool.filter(function (q) { return q.type === 'image'; }).map(function (q) { return questionItem(q, true, ctx); }).join('') || '<div class="empty small">还没有照片错题。</div>') +
    '</div>';
}

function pageTeacher() {
  var ctx = dashboardCtx();
  var st = ctxStats(ctx);
  var list = st.key.concat(st.wrong.filter(function (q) { return !((recInCtx(ctx, q.id).wrong >= 2 || recInCtx(ctx, q.id).starred) && !recInCtx(ctx, q.id).mastered); }));
  var byPoint = {};
  list.forEach(function (q) { var p = pointOf(q); (byPoint[p] = byPoint[p] || []).push(q); });
  var points = Object.keys(byPoint);
  var grades = ctx.settings.grades.map(gradeName).join('、') || '—';
  return '<div class="card"><div class="card-head"><div><div class="card-title">老师看板 · ' + esc(st.name) + '</div><div class="card-sub">按知识点汇总常错题，便于课堂重点讲解</div></div>' + childSelectHtml(ctx) + '</div>' +
    '<div class="grid grid-4">' +
      metric('待关注知识点', points.length + ' 个', '按错误次数排序', 'blue') +
      metric('重点题', st.key.length + ' 题', '错≥2次或标记重点', 'red') +
      metric('照片题', st.photo + ' 题', '来自试卷 / 作业', 'amber') +
      metric('累计正确率', st.accuracy + '%', st.total + ' 次作答', 'green') +
    '</div></div>' +
    '<div class="grid grid-2">' +
      '<div class="card"><div class="card-head"><div class="card-title">学生基本信息</div></div>' +
        '<div class="stat-line"><span>姓名</span><span>' + esc(st.name) + '</span></div>' +
        '<div class="stat-line"><span>年级</span><span>' + esc(grades) + '</span></div>' +
        '<div class="stat-line"><span>待复习错题</span><span>' + st.wrong.length + ' 题</span></div>' +
        '<div class="stat-line"><span>已归档掌握</span><span>' + st.mastered + ' 题</span></div>' +
        '<div class="stat-line"><span>最近作答</span><span>' + dateStr(st.lastTime) + '</span></div>' +
        '<div class="hr"></div><button class="btn btn-sm" data-act="goto-wrong">打开错题管理</button>' +
      '</div>' +
      '<div class="card"><div class="card-head"><div class="card-title">学习使用情况</div></div>' + miniBars(st.last7) +
        '<div class="hr"></div><div class="row"><button class="btn btn-sm" data-act="print">打印讲解清单</button><button class="btn btn-sm" data-act="wrong-export-html">导出复习卷</button></div>' +
      '</div>' +
    '</div>' +
    '<div class="card"><div class="card-head"><div class="card-title">最近作答记录</div><span class="card-sub">最近 15 条</span></div>' + recentRecords(ctx, 15) + '</div>' +
    (points.length ? points.map(function (p, i) {
      return '<div class="card"><div class="card-head"><div class="card-title">' + esc(p) + ' · ' + byPoint[p].length + ' 题</div><span class="card-sub">累计错误 ' + byPoint[p].reduce(function (s, q) { return s + recInCtx(ctx, q.id).wrong; }, 0) + ' 次</span></div>' +
        '<div class="field" style="width:100%">讲解建议<textarea class="note-area" id="note-' + i + '" placeholder="写下这个知识点的讲解重点或引导话术">' + esc(ctx.teacherNotes[p] || '') + '</textarea></div>' +
        '<div class="row" style="margin-top:8px"><button class="btn btn-sm" data-act="save-note" data-point="' + esc(p) + '" data-index="' + i + '">保存建议</button></div>' +
        '<div class="hr"></div>' + byPoint[p].map(function (q) { return questionItem(q, false, ctx); }).join('') + '</div>';
    }).join('') : '<div class="card empty"><div class="empty-title">暂时没有错题</div>等孩子刷过题或上传照片后再来看。</div>');
}


/* ============================================================
 * 真题录入 / 题源偏好 / 公式渲染（按题库技能规范）
 * 纯文本字段保留便于搜索，m 系列字段仅用于显示渲染
 * ============================================================ */
var EXAMPLE_IDS = {};
if (typeof DEFAULT_QUESTIONS !== 'undefined') DEFAULT_QUESTIONS.forEach(function (q) { EXAMPLE_IDS[q.id] = true; });
function isExample(q) { return !!(q && EXAMPLE_IDS[q.id] && !q.src && !q.srcNo); }
function isRealQuestion(q) { return !isExample(q); }
function sourceMode() { return (settings && settings.sourceMode) || 'all'; }

var MFSUB = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', '₊': '+', '₋': '−', 'ₙ': 'n', 'ₓ': 'x' };
function mfBrace(s, start) {
  var depth = 0;
  for (var i = start; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') { depth--; if (depth === 0) return { body: s.slice(start + 1, i), end: i + 1 }; }
  }
  return null;
}
function mfRender(s) {
  s = String(s || '');
  var out = '', i = 0;
  while (i < s.length) {
    if (s.slice(i, i + 6) === '\\frac{') {
      var g1 = mfBrace(s, i + 5);
      if (g1) {
        var g2 = mfBrace(s, g1.end);
        if (g2) { out += '<span class="mfrac"><span>' + mfRender(g1.body) + '</span><span>' + mfRender(g2.body) + '</span></span>'; i = g2.end; continue; }
      }
    }
    if ((s[i] === '^' || s[i] === '_') && s[i + 1] === '{') {
      var b = mfBrace(s, i + 1);
      if (b) { var tag = s[i] === '^' ? 'sup' : 'sub'; out += '<' + tag + '>' + mfRender(b.body) + '</' + tag + '>'; i = b.end; continue; }
    }
    if (MFSUB[s[i]]) { out += '<sub>' + MFSUB[s[i]] + '</sub>'; i++; continue; }
    out += s[i]; i++;
  }
  return out;
}
function fmtQ(q, key) {
  var mk = { stem: 'mstem', answer: 'mans', analysis: 'msol' }[key];
  var v = (mk && q[mk]) ? q[mk] : (q[key] || '');
  return mfRender(esc(v));
}
function fmtOpt(q, i) {
  var mo = q.mopts && q.mopts[i];
  var v = mo || (q.options && q.options[i]) || '';
  return mfRender(esc(v));
}
function qPhoto(q) { return q.fig || (q.type === 'image' ? q.image : '') || ''; }

/* ---------- 图形题图解渲染（只给思路，不给答案） ---------- */
function dgGrid(rows, cols, cell) {
  var out = '';
  for (var r = 0; r < rows.length; r++) {
    for (var c = 0; c < cols; c++) {
      var on = !!rows[r][c];
      out += '<rect x="' + (c * cell + 1) + '" y="' + (r * cell + 1) + '" width="' + (cell - 2) + '" height="' + (cell - 2) + '" rx="3" fill="' + (on ? '#3b6ef6' : '#ffffff') + '" stroke="' + (on ? '#3b6ef6' : '#cbd5e1') + '" stroke-width="1"/>';
    }
  }
  return out;
}
function dgViews(d) {
  var cell = 26;
  var fw = (d.front && d.front[0] ? d.front[0].length : 3) * cell;
  var lw = (d.left && d.left[0] ? d.left[0].length : 2) * cell;
  var fh = (d.front ? d.front.length : 2) * cell;
  var lh = (d.left ? d.left.length : 2) * cell;
  var pad = 8, gap = 22, top = 20, labelH = 24;
  var totalW = fw + gap + lw + pad * 2;
  var totalH = Math.max(fh, lh) + top + labelH + pad * 2 + 18;
  var s = '<svg viewBox="0 0 ' + totalW + ' ' + totalH + '" width="100%" style="max-width:' + totalW + 'px;height:auto" role="img" aria-label="三视图图解">';
  s += '<text x="' + pad + '" y="13" font-size="11" fill="#6b7280">主视图（从正面看）</text>';
  s += '<g transform="translate(' + pad + ',' + top + ')">' + dgGrid(d.front || [], d.front && d.front[0] ? d.front[0].length : 3, cell) + '</g>';
  s += '<text x="' + (pad + fw / 2) + '" y="' + (top + fh + 15) + '" font-size="11" fill="#6b7280" text-anchor="middle">左　　　　右</text>';
  var lx = pad + fw + gap;
  s += '<text x="' + lx + '" y="13" font-size="11" fill="#6b7280">左视图（从左面看）</text>';
  s += '<g transform="translate(' + lx + ',' + top + ')">' + dgGrid(d.left || [], d.left && d.left[0] ? d.left[0].length : 2, cell) + '</g>';
  s += '<text x="' + (lx + lw / 2) + '" y="' + (top + lh + 15) + '" font-size="11" fill="#d9485f" text-anchor="middle" font-weight="600">后　　　前</text>';
  s += '</svg>';
  return s;
}
function dgTriangle(d) {
  var W = 250, H = 150, x0 = 46, y0 = 116, x1 = 214, y1 = 116, y2 = 30;
  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:' + W + 'px;height:auto" role="img" aria-label="三角形图解">';
  s += '<line x1="' + x0 + '" y1="' + y0 + '" x2="' + x1 + '" y2="' + y1 + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="' + x0 + '" y1="' + y0 + '" x2="' + x0 + '" y2="' + y2 + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="' + x0 + '" y1="' + y2 + '" x2="' + x1 + '" y2="' + y1 + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<rect x="' + x0 + '" y="' + (y0 - 13) + '" width="13" height="13" fill="none" stroke="#6b7280" stroke-width="1"/>';
  s += '<text x="' + ((x0 + x1) / 2) + '" y="' + (y0 + 18) + '" font-size="14" fill="#1f2937" text-anchor="middle" font-weight="600">' + esc(String(d.a == null ? 'a' : d.a)) + '</text>';
  s += '<text x="' + (x0 - 12) + '" y="' + ((y0 + y2) / 2) + '" font-size="14" fill="#1f2937" text-anchor="end" font-weight="600">' + esc(String(d.b == null ? 'b' : d.b)) + '</text>';
  s += '<text x="' + ((x0 + x1) / 2 + 16) + '" y="' + ((y2 + y1) / 2) + '" font-size="14" fill="#d9485f" text-anchor="start" font-weight="600">' + esc(String(d.c == null ? 'c' : d.c)) + '</text>';
  s += '<text x="' + (x1 + 4) + '" y="' + (y0 + 4) + '" font-size="11" fill="#6b7280">底边 a · 竖边 b · 斜边 c</text>';
  s += '</svg>';
  return s;
}
function dgAxes(d) {
  var W = 240, H = 220, cx = 120, cy = 110, step = 18;
  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:' + W + 'px;height:auto" role="img" aria-label="坐标系图解">';
  for (var g = -5; g <= 5; g++) {
    if (g === 0) continue;
    s += '<line x1="' + (cx + g * step) + '" y1="' + (cy - 90) + '" x2="' + (cx + g * step) + '" y2="' + (cy + 90) + '" stroke="#eef2f7" stroke-width="1"/>';
    s += '<line x1="' + (cx - 90) + '" y1="' + (cy + g * step) + '" x2="' + (cx + 90) + '" y2="' + (cy + g * step) + '" stroke="#eef2f7" stroke-width="1"/>';
  }
  s += '<line x1="' + (cx - 96) + '" y1="' + cy + '" x2="' + (cx + 100) + '" y2="' + cy + '" stroke="#1f2937" stroke-width="1.5" marker-end="url(#arrow)"/>';
  s += '<line x1="' + cx + '" y1="' + (cy + 96) + '" x2="' + cx + '" y2="' + (cy - 100) + '" stroke="#1f2937" stroke-width="1.5" marker-end="url(#arrow)"/>';
  s += '<text x="' + (cx + 104) + '" y="' + (cy + 4) + '" font-size="12" fill="#1f2937">x</text>';
  s += '<text x="' + (cx + 5) + '" y="' + (cy - 98) + '" font-size="12" fill="#1f2937">y</text>';
  s += '<text x="' + (cx - 92) + '" y="' + (cy - 82) + '" font-size="10" fill="#9aa3b2">第二象限</text>';
  s += '<text x="' + (cx + 44) + '" y="' + (cy - 82) + '" font-size="10" fill="#9aa3b2">第一象限</text>';
  (d.points || []).forEach(function (pt) {
    if (pt[0] == null || pt[1] == null) {
      s += '<text x="' + (cx + 30) + '" y="' + (cy + 44) + '" font-size="13" fill="#3b6ef6" font-weight="600">' + esc(String(pt[2] || '')) + '</text>';
      return;
    }
    var px = cx + pt[0] * step, py = cy - pt[1] * step;
    s += '<circle cx="' + px + '" cy="' + py + '" r="5" fill="#3b6ef6"/>';
    s += '<text x="' + (px + 8) + '" y="' + (py - 8) + '" font-size="13" fill="#d9485f" font-weight="600">' + esc(String(pt[2] || ('(' + pt[0] + ',' + pt[1] + ')'))) + '</text>';
  });
  s += '<defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" fill="#1f2937"/></marker></defs>';
  s += '</svg>';
  return s;
}
function dgIsosceles(d) {
  var W = 260, H = 178, ax = 130, ay = 22, bx = 45, by = 145, cx = 215, cy = 145;
  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:' + W + 'px;height:auto" role="img" aria-label="等腰三角形图解">';
  s += '<line x1="' + ax + '" y1="' + ay + '" x2="' + bx + '" y2="' + by + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="' + ax + '" y1="' + ay + '" x2="' + cx + '" y2="' + cy + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="' + bx + '" y1="' + by + '" x2="' + cx + '" y2="' + cy + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="83" y1="78" x2="93" y2="87" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="177" y1="78" x2="167" y2="87" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<text x="' + ax + '" y="14" font-size="11" fill="#6b7280" text-anchor="middle">刻痕表示两腰相等</text>';
  var sides = esc(String(d.a == null ? '?' : d.a)) + ' 或 ' + esc(String(d.b == null ? '?' : d.b)) + '?';
  s += '<text x="80" y="70" font-size="14" fill="#d9485f" text-anchor="end" font-weight="600">腰 ' + sides + '</text>';
  s += '<text x="180" y="70" font-size="14" fill="#d9485f" text-anchor="start" font-weight="600">腰 ' + sides + '</text>';
  s += '<text x="' + ax + '" y="165" font-size="14" fill="#d9485f" text-anchor="middle" font-weight="600">底 ' + sides + '</text>';
  s += '</svg>';
  return s;
}
function dgSimilar(d) {
  var W = 270, H = 182, ax = 135, ay = 18, bx = 45, by = 150, cx = 225, cy = 150, dx = 105, dy = 62, ex = 165, ey = 62;
  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:' + W + 'px;height:auto" role="img" aria-label="相似三角形图解 DE平行BC">';
  s += '<line x1="' + ax + '" y1="' + ay + '" x2="' + bx + '" y2="' + by + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="' + ax + '" y1="' + ay + '" x2="' + cx + '" y2="' + cy + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="' + bx + '" y1="' + by + '" x2="' + cx + '" y2="' + cy + '" stroke="#3b6ef6" stroke-width="2"/>';
  s += '<line x1="' + dx + '" y1="' + dy + '" x2="' + ex + '" y2="' + ey + '" stroke="#d9485f" stroke-width="2"/>';
  s += '<circle cx="' + ax + '" cy="' + ay + '" r="2.5" fill="#1f2937"/><circle cx="' + bx + '" cy="' + by + '" r="2.5" fill="#1f2937"/><circle cx="' + cx + '" cy="' + cy + '" r="2.5" fill="#1f2937"/>';
  s += '<circle cx="' + dx + '" cy="' + dy + '" r="2.5" fill="#d9485f"/><circle cx="' + ex + '" cy="' + ey + '" r="2.5" fill="#d9485f"/>';
  s += '<text x="' + ax + '" y="13" font-size="12" fill="#1f2937" text-anchor="middle">A</text>';
  s += '<text x="' + (bx - 7) + '" y="' + (by + 15) + '" font-size="12" fill="#1f2937">B</text>';
  s += '<text x="' + (cx + 3) + '" y="' + (cy + 15) + '" font-size="12" fill="#1f2937">C</text>';
  s += '<text x="' + (dx - 9) + '" y="' + (dy - 4) + '" font-size="12" fill="#d9485f" text-anchor="end">D</text>';
  s += '<text x="' + (ex + 9) + '" y="' + (ey - 4) + '" font-size="12" fill="#d9485f">E</text>';
  s += '<text x="38" y="105" font-size="11" fill="#d9485f">' + esc(String(d.ratio || 'AD:DB=1:2')) + '</text>';
  s += '<text x="182" y="92" font-size="11" fill="#d9485f">' + esc(String(d.parallel || 'DE∥BC')) + '</text>';
  s += '</svg>';
  return s;
}
function renderDiagram(q) {
  var d = q && q.diagram;
  if (!d) return '';
  var art = '';
  if (d.kind === 'views') art = dgViews(d);
  else if (d.kind === 'triangle') art = dgTriangle(d);
  else if (d.kind === 'axes') art = dgAxes(d);
  else if (d.kind === 'isosceles') art = dgIsosceles(d);
  else if (d.kind === 'similar') art = dgSimilar(d);
  var hint = '<div class="dg-hint"><b>思路引导</b><div>' + mfRender(esc(d.hint || '')) + '</div>' + (d.note ? '<div class="dg-note">' + mfRender(esc(d.note)) + '</div>' : '') + '</div>';
  var figure = art ? '<div class="dg-figure">' + art + '</div>' : '';
  return '<div class="diagram-card"><div class="dg-title">' + esc(d.title || '图解') + '</div>' + figure + hint + '</div>';
}


/* ---------- 技能题库 HTML（window.QUESTIONS）导入 ---------- */
function parseBankHtmlQuestions(text) {
  var m = /window\.QUESTIONS\s*=\s*/.exec(text);
  if (!m) throw new Error('未找到 window.QUESTIONS 题目数组');
  var start = text.indexOf('[', m.index);
  if (start < 0) throw new Error('题目数组起始位置无效');
  var depth = 0, inStr = false, quote = '', escaped = false;
  for (var i = start; i < text.length; i++) {
    var ch = text[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue; }
    if (ch === '[') depth++;
    else if (ch === ']') { depth--; if (depth === 0) return JSON.parse(text.slice(start, i + 1)); }
  }
  throw new Error('题目数组未闭合');
}
function bankGradeId(grade) {
  var g = String(grade || '');
  if (g.indexOf('七') >= 0) return g.indexOf('下') >= 0 ? '7x' : '7s';
  if (g.indexOf('八') >= 0) return g.indexOf('下') >= 0 ? '8x' : '8s';
  if (g.indexOf('九') >= 0) return g.indexOf('下') >= 0 ? '9x' : '9s';
  return '';
}
function bankChapterId(b) {
  var gid = bankGradeId(b.grade);
  var kp = String(b.kp || '');
  if (gid && kp) {
    var hit = CHAPTERS.find(function (c) { return c.grade === gid && (kp.indexOf(c.name) >= 0 || c.name.indexOf(kp) >= 0 || kp.indexOf(c.name.slice(0, 2)) >= 0); });
    if (hit) return hit.id;
  }
  var fallback = CHAPTERS.find(function (c) { return c.grade === gid; });
  return fallback ? fallback.id : (CHAPTERS[0] || { id: '7s1' }).id;
}
function bankOptions(opts) {
  if (Array.isArray(opts)) return opts.length ? opts : null;
  var s = String(opts || '').trim();
  if (!s) return null;
  var parts = s.split(/　+|\s{2,}|(?=[A-D][.．、])/).map(function (x) { return x.trim().replace(/^[A-D][.．、]\s*/, ''); }).filter(Boolean);
  return parts.length >= 2 ? parts : null;
}
function mapBankQuestion(b, idx) {
  var typeMap = { '选择题': 'choice', '填空题': 'fill', '解答题': 'solve' };
  var diffMap = { '易': 1, '中': 2, '难': 3 };
  var ans = String(b.ans || '').trim();
  var note = String(b.note || '').trim();
  if (!ans) note = (note ? note + '；' : '') + '需核对原卷';
  var q = {
    id: 'bank-' + (b.id === undefined ? idx : b.id) + '-' + (b.srcNo || idx),
    chapterId: bankChapterId(b),
    type: typeMap[String(b.type || '').trim()] || 'solve',
    difficulty: diffMap[String(b.diff || '').trim()] || 1,
    point: String(b.kp || '未分类').trim(),
    stem: String(b.stem || '').trim(),
    options: null,
    answer: ans,
    analysis: String(b.sol || '').trim(),
    src: String(b.src || '').trim(),
    srcNo: b.srcNo === undefined ? '' : String(b.srcNo),
    score: b.score === undefined ? '' : b.score,
    note: note,
    fig: String(b.fig || '').trim()
  };
  q.options = bankOptions(b.opts);
  if (q.type === 'choice' && (!q.options || q.options.length < 2)) q.type = 'solve';
  ['mstem', 'mopts', 'mans', 'msol'].forEach(function (k) { if (b[k]) q[k] = b[k]; });
  var ch = CHAPTERS.find(function (c) { return c.id === q.chapterId; });
  if (ch && bankGradeId(b.grade) && ch.grade !== bankGradeId(b.grade)) {
    q.note = (q.note ? q.note + '；' : '') + '章节按年级兜底，需核对';
  }
  return q;
}
function importBankHtml(text) {
  var arr = parseBankHtmlQuestions(text);
  if (!Array.isArray(arr)) throw new Error('题目数据不是数组');
  var added = 0, skipped = 0, needCheck = 0;
  arr.forEach(function (b, i) {
    if (!b || !String(b.stem || '').trim()) { skipped++; return; }
    var q = mapBankQuestion(b, i);
    if (questions.some(function (x) { return x.id === q.id; })) {
      var n = 2;
      while (questions.some(function (x) { return x.id === q.id + '-' + n; })) n++;
      q.id = q.id + '-' + n;
    }
    questions.push(q);
    added++;
    if (!q.answer) needCheck++;
  });
  save(STORE_Q, questions);
  return { added: added, skipped: skipped, needCheck: needCheck, total: arr.length };
}

function questionItem(q, showActions, ctx) {
  var r = ctx ? recInCtx(ctx, q.id) : recOf(q.id);
  var other = !!(ctx && activeUser && ctx.uid !== activeUser.id);
  var tags = '<span class="tag blue">' + esc(gradeName(gradeOf(q))) + '</span><span class="tag">' + esc(chapterOf(q).name) + '</span>' +
    '<span class="tag purple">' + esc(pointOf(q)) + '</span>' +
    (r.starred ? '<span class="tag red">★ 重点</span>' : '') +
    (r.wrong >= 2 ? '<span class="tag red">高频错 ' + r.wrong + ' 次</span>' : (r.wrong ? '<span class="tag amber">错 ' + r.wrong + ' 次</span>' : ''));
  var actions = '';
  if (showActions && other) {
    actions = '<div class="small muted" style="margin-top:8px">正在查看其他孩子的记录；要修改请先从顶栏切换到该孩子。</div>';
  } else if (showActions) {
    actions = '<div class="list-actions"><button class="btn btn-sm btn-primary" data-act="redo" data-id="' + esc(q.id) + '">重做本题</button>' +
      (r.starred ? '<button class="btn btn-sm" data-act="toggle-star" data-id="' + esc(q.id) + '">取消重点</button>' : '<button class="btn btn-sm btn-amber" data-act="toggle-star" data-id="' + esc(q.id) + '">★ 标记重点</button>') +
      (r.mastered ? '<button class="btn btn-sm" data-act="unmaster" data-id="' + esc(q.id) + '">移出档案</button>' : '<button class="btn btn-sm btn-green" data-act="master" data-id="' + esc(q.id) + '">标记已掌握</button>') +
      '<button class="btn btn-sm btn-danger" data-act="remove-rec" data-id="' + esc(q.id) + '">删除记录</button></div>';
  }
  var photo = q.type === 'image' && q.image ? '<div><img class="photo-thumb" src="' + esc(q.image) + '"> <a class="small" href="' + esc(q.image) + '" target="_blank" rel="noopener">查看原图</a></div>' : '';
  return '<div class="list-item"><div class="list-meta">' + tags + (q.src ? '<span class="tag green">真题</span>' : '') + (q.note ? '<span class="tag amber">需核对</span>' : '') + '</div>' +
    '<div class="list-stem">' + fmtQ(q, 'stem') + '</div>' + (photo || (qPhoto(q) ? '<div><img class="q-photo" src="' + esc(qPhoto(q)) + '"></div>' : '')) +
    '<div class="small muted">正确答案：' + (q.answer ? fmtQ(q, 'answer') : '（自行核对图片）') +
    (q.src ? ' · 来源：' + esc(q.src) + (q.srcNo ? ' 第' + esc(q.srcNo) + '题' : '') : '') +
    (q.note ? ' · ' + esc(q.note) : '') +
    ' · 上次错误：' + dateStr(r.lastWrong) + '</div>' + actions + '</div>';
}
function selectOpts(items, current) {
  return items.map(function (x) {
    var v = Array.isArray(x) ? x[0] : x;
    var label = Array.isArray(x) ? x[1] : x;
    return '<option value="' + esc(v) + '"' + (String(current) === String(v) ? ' selected' : '') + '>' + esc(label) + '</option>';
  }).join('');
}
function wrongFiltered() {
  var f = wrongFilter;
  var kw = String(f.keyword || '').trim().toLowerCase();
  var min = parseInt(f.minWrong, 10) || 1;
  var list = wrongList().filter(function (q) {
    var r = recOf(q.id);
    if (f.grade !== 'all' && gradeOf(q) !== f.grade) return false;
    if (f.chapter !== 'all' && q.chapterId !== f.chapter) return false;
    if (f.point !== 'all' && pointOf(q) !== f.point) return false;
    if (f.type !== 'all' && q.type !== f.type) return false;
    if ((r.wrong || 0) < min) return false;
    if (f.onlyKey && !isKey(q)) return false;
    if (f.onlyStar && !r.starred) return false;
    if (f.onlyPhoto && q.type !== 'image') return false;
    if (kw && (String(q.stem || '') + ' ' + pointOf(q) + ' ' + String(q.answer || '') + ' ' + String(q.analysis || '')).toLowerCase().indexOf(kw) === -1) return false;
    return true;
  });
  list.sort(function (a, b) {
    var ra = recOf(a.id), rb = recOf(b.id);
    if (f.sort === 'recent') return (rb.lastWrong || 0) - (ra.lastWrong || 0);
    if (f.sort === 'point') return pointOf(a).localeCompare(pointOf(b), 'zh-CN');
    return (rb.wrong || 0) - (ra.wrong || 0);
  });
  return list;
}
function wrongPaperBody(list, withAnswer) {
  var name = currentName();
  var time = new Date().toLocaleString('zh-CN', { hour12: false });
  var head = '<div class="paper-head"><h1>错题复习卷</h1><div class="paper-meta">孩子：' + esc(name) + '　导出时间：' + esc(time) + '　共 ' + list.length + ' 题' +
    (withAnswer ? '　（含答案解析）' : '　（答题卷，答案另存）') + '</div></div>';
  var items = list.map(function (q, i) {
    var r = recOf(q.id);
    var typeName = { choice: '选择题', fill: '填空题', solve: '解答题', image: '图片题' }[q.type] || '题目';
    var html = '<div class="paper-q"><div class="paper-title">' + (i + 1) + '. [' + esc(pointOf(q)) + '] ' + typeName +
      '　错 ' + (r.wrong || 0) + ' 次' + (r.starred ? '　★重点' : '') + '</div>' +
      '<div class="paper-stem">' + (q.stem ? fmtQ(q, 'stem') : '（见题目图片）') + '</div>';
    var pimg = qPhoto(q); if (pimg) html += '<img class="paper-img" src="' + esc(pimg) + '" alt="题目图片">';
    if (q.type === 'choice' && q.options && q.options.length) {
      html += '<div class="paper-options">' + q.options.map(function (o, j) {
        return '<div>' + String.fromCharCode(65 + j) + '. ' + fmtOpt(q, j) + '</div>';
      }).join('') + '</div>';
    }
    if (withAnswer) {
      html += '<div class="paper-ans"><b>答案：</b>' + (q.answer ? fmtQ(q, 'answer') : '（请对照图片 / 需核对原卷）') + '<br><b>解析：</b>' + (q.analysis ? fmtQ(q, 'analysis') : '暂无解析') + (q.note ? '<br><b>备注：</b>' + esc(q.note) : '') + '</div>';
    } else {
      html += '<div class="paper-blank">答：________________________________________________</div>';
    }
    return html + '</div>';
  }).join('');
  return head + items;
}
function wrongPaperHtml(list, withAnswer) {
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>错题复习卷 · ' + esc(currentName()) + '</title>' +
    '<style>body{font-family:"Microsoft YaHei",sans-serif;color:#1f2937;max-width:820px;margin:30px auto;padding:0 20px;line-height:1.7}' +
    'h1{font-size:22px;text-align:center;margin:0 0 6px}.paper-meta{text-align:center;color:#6b7280;font-size:12px;margin-bottom:24px}' +
    '.paper-q{border-top:1px dashed #d1d5db;padding:16px 0;page-break-inside:avoid}.paper-title{font-weight:600;font-size:14px;margin-bottom:8px}' +
    '.paper-stem{white-space:pre-wrap;margin-bottom:8px}.paper-options{margin:6px 0 6px 18px}.paper-options div{margin:2px 0}' +
    '.paper-img{max-width:100%;max-height:360px;display:block;margin:8px 0}.paper-ans{background:#f3f7ff;border-radius:8px;padding:10px;margin-top:10px;font-size:13px}' +
    '.paper-blank{margin-top:12px;color:#9aa3b2}.mfrac{display:inline-flex;flex-direction:column;vertical-align:middle;text-align:center;margin:0 3px}.mfrac>span:first-child{border-bottom:1px solid currentColor;padding:0 4px}.mfrac>span:last-child{padding:0 4px}sup,sub{font-size:.75em}@media print{body{margin:0}}</style></head><body>' +
    wrongPaperBody(list, withAnswer) + '</body></html>';
}
function exportWrong(list, format) {
  if (!list.length) { toast('当前筛选没有错题'); return; }
  var withAnswer = !!wrongFilter.withAnswer;
  var stamp = new Date().toISOString().slice(0, 10);
  if (format === 'json') {
    var data = list.map(function (q) {
      var r = recOf(q.id);
      return {
        id: q.id, chapterId: q.chapterId, type: q.type, point: pointOf(q), stem: q.stem,
        options: q.options || null, answer: q.answer, analysis: q.analysis, image: q.image || null,
        wrong: r.wrong || 0, right: r.right || 0, starred: !!r.starred, mastered: !!r.mastered,
        lastWrong: r.lastWrong || 0
      };
    });
    downloadText('错题-' + currentName() + '-' + stamp + '.json', JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
    toast('已导出 ' + list.length + ' 道错题（JSON）');
  } else {
    downloadText('错题复习卷-' + currentName() + '-' + stamp + '.html', wrongPaperHtml(list, withAnswer), 'text/html;charset=utf-8');
    toast('已导出复习卷，可用浏览器打开并打印');
  }
}
function printWrong() {
  var list = wrongFiltered();
  if (!list.length) { toast('当前筛选没有错题'); return; }
  var area = document.getElementById('printArea');
  if (!area) { toast('打印区域不可用'); return; }
  area.innerHTML = wrongPaperBody(list, !!wrongFilter.withAnswer);
  window.print();
}
function applyWrongFilter() {
  wrongFilter.grade = document.getElementById('wfGrade').value;
  wrongFilter.chapter = document.getElementById('wfChapter').value;
  wrongFilter.point = document.getElementById('wfPoint').value;
  wrongFilter.type = document.getElementById('wfType').value;
  wrongFilter.minWrong = document.getElementById('wfMinWrong').value;
  wrongFilter.sort = document.getElementById('wfSort').value;
  wrongFilter.keyword = document.getElementById('wfKeyword').value;
  wrongFilter.onlyKey = !!document.getElementById('wfKey').checked;
  wrongFilter.onlyStar = !!document.getElementById('wfStar').checked;
  wrongFilter.onlyPhoto = !!document.getElementById('wfPhoto').checked;
  wrongFilter.withAnswer = !!document.getElementById('wfAnswer').checked;
  render();
  toast('筛选已应用');
}
function resetWrongFilter() {
  wrongFilter = { grade: 'all', chapter: 'all', point: 'all', type: 'all', minWrong: '1', onlyKey: false, onlyStar: false, onlyPhoto: false, keyword: '', sort: 'wrong', withAnswer: false };
  render();
  toast('筛选已重置');
}
function pageWrong() {
  var all = wrongList();
  var f = wrongFilter;
  var list = wrongFiltered();
  var points = Object.keys(all.reduce(function (m, q) { m[pointOf(q)] = 1; return m; }, {})).sort();
  var chapters = CHAPTERS.filter(function (c) { return settings.grades.indexOf(c.grade) !== -1; });
  var types = [['choice', '选择题'], ['fill', '填空题'], ['solve', '解答题'], ['image', '图片题']];
  var grades = GRADES.filter(function (g) { return settings.grades.indexOf(g.id) !== -1; }).map(function (g) { return [g.id, g.name]; });
  return '' +
    '<div class="grid grid-4">' +
      metric('错题总数', all.length + ' 题', '自动收集，按错误次数排序', 'red') +
      metric('重点错题', keyList().length + ' 题', '错≥2次或标记重点', 'amber') +
      metric('当前筛选', list.length + ' 题', '下方筛选条件命中', 'blue') +
      metric('已归档', masteredList().length + ' 题', '连续答对后移出错题本', 'green') +
    '</div>' +
    '<div class="card"><div class="card-head"><div class="card-title">错题分布</div><span class="card-sub">错误次数最多的知识点</span></div>' + pointBars(all, 8) + '</div>' +
    '<div class="card"><div class="card-head"><div><div class="card-title">错题筛选</div><div class="card-sub">可组合筛选，导出或打印用于复习 / 考试</div></div></div>' +
      '<div class="row">' +
        '<label class="field">年级<select id="wfGrade">' + selectOpts([['all', '全部年级']].concat(grades), f.grade) + '</select></label>' +
        '<label class="field">章节<select id="wfChapter">' + selectOpts([['all', '全部章节']].concat(chapters.map(function (c) { return [c.id, c.name]; })), f.chapter) + '</select></label>' +
        '<label class="field">知识点<select id="wfPoint">' + selectOpts([['all', '全部知识点']].concat(points.map(function (p) { return [p, p]; })), f.point) + '</select></label>' +
        '<label class="field">题型<select id="wfType">' + selectOpts([['all', '全部题型']].concat(types), f.type) + '</select></label>' +
        '<label class="field">错误次数<select id="wfMinWrong">' + selectOpts([['1', '至少 1 次'], ['2', '至少 2 次（重点）'], ['3', '至少 3 次']], f.minWrong) + '</select></label>' +
        '<label class="field">排序<select id="wfSort">' + selectOpts([['wrong', '错误次数最多'], ['recent', '最近错误优先'], ['point', '按知识点']], f.sort) + '</select></label>' +
      '</div>' +
      '<div class="row" style="margin-top:12px">' +
        '<label class="field" style="min-width:220px">关键词<input type="text" id="wfKeyword" placeholder="题干 / 答案 / 解析 / 知识点" value="' + esc(f.keyword) + '"></label>' +
        '<label class="check"><input type="checkbox" id="wfKey"' + (f.onlyKey ? ' checked' : '') + '> 仅重点题（错≥2或标记）</label>' +
        '<label class="check"><input type="checkbox" id="wfStar"' + (f.onlyStar ? ' checked' : '') + '> 仅手动标记重点</label>' +
        '<label class="check"><input type="checkbox" id="wfPhoto"' + (f.onlyPhoto ? ' checked' : '') + '> 仅照片题</label>' +
        '<label class="check"><input type="checkbox" id="wfAnswer"' + (f.withAnswer ? ' checked' : '') + '> 导出 / 打印含答案解析</label>' +
      '</div>' +
      '<div class="row" style="margin-top:14px"><button class="btn btn-primary" data-act="wrong-apply">应用筛选</button><button class="btn" data-act="wrong-reset">重置筛选</button>' +
      '<button class="btn btn-green" data-act="wrong-export-json">导出错题 JSON</button>' +
      '<button class="btn btn-green" data-act="wrong-export-html">导出复习卷 HTML</button>' +
      '<button class="btn" data-act="wrong-print">打印筛选错题</button></div>' +
      '<div class="small muted" style="margin-top:10px">重点题 = 累计错误 ≥ 2 次，或手动点“★ 标记重点”。导出的 HTML 可用浏览器打开后直接打印；不勾选答案解析时生成的是空白答题卷。</div>' +
    '</div>' +
    '<div class="card"><div class="card-head"><div><div class="card-title">我的错题（筛选结果）</div><div class="card-sub">共 ' + list.length + ' 题 · 当前身份 ' + esc(currentName()) + '</div></div>' +
      '<div class="row"><button class="btn btn-sm" data-act="goto-target">全部常错题测试</button><button class="btn btn-sm" data-act="wrong-print">打印结果</button></div></div>' +
      (list.length ? list.map(function (q) { return questionItem(q, true); }).join('') : '<div class="empty"><div class="empty-title">当前筛选没有错题</div>可以调整筛选条件，或去刷题中心积累错题。</div>') +
    '</div>';
}
function pointAggregate() {
  var map = {};
  activeQuestions().forEach(function (q) {
    var p = pointOf(q), r = recOf(q.id);
    var a = map[p] || (map[p] = {
      point: p, questions: 0, pending: 0, wrong: 0, starred: 0, mastered: 0,
      totalWrong: 0, lastWrong: 0, photo: 0, chapterIds: {}, chapterNames: {}, ids: []
    });
    a.questions++; a.ids.push(q.id);
    if (q.type === 'image') a.photo++;
    if ((r.wrong || 0) > 0 && !r.mastered) {
      a.pending++;
      a.totalWrong += r.wrong || 0;
      a.lastWrong = Math.max(a.lastWrong, r.lastWrong || 0);
    }
    if (r.starred && !r.mastered) a.starred++;
    if (r.mastered) a.mastered++;
    a.chapterIds[q.chapterId] = true;
    a.chapterNames[gradeName(gradeOf(q)) + ' · ' + chapterOf(q).name] = true;
  });
  var list = Object.keys(map).map(function (k) {
    var a = map[k];
    a.chapterIds = Object.keys(a.chapterIds);
    a.chapterNames = Object.keys(a.chapterNames);
    a.hot = a.totalWrong >= 3;
    a.weak = a.totalWrong >= 4 || (a.pending >= 2 && a.totalWrong >= 3) || a.starred > 0;
    return a;
  }).filter(function (a) {
    return a.totalWrong > 0 || a.mastered > 0 || a.starred > 0 || !!pointStats[a.point];
  });
  list.sort(function (a, b) {
    return b.totalWrong - a.totalWrong || b.pending - a.pending || a.point.localeCompare(b.point, 'zh-CN');
  });
  return list;
}
function stageStats() {
  var now = Date.now(), day = 86400000;
  var curFrom = now - 7 * day, prevFrom = now - 14 * day;
  function calc(from, to) {
    var logs = studyLog.filter(function (x) { return x.time >= from && x.time < to; });
    var ok = logs.filter(function (x) { return x.correct; }).length;
    var ids = {};
    logs.forEach(function (x) { ids[x.qid] = 1; });
    return { attempts: logs.length, correct: ok, wrong: logs.length - ok,
      accuracy: logs.length ? Math.round(ok / logs.length * 100) : 0, distinct: Object.keys(ids).length };
  }
  var cur = calc(curFrom, now + 1), prev = calc(prevFrom, curFrom);
  var newMastered = activeQuestions().filter(function (q) {
    var r = recOf(q.id);
    return r.mastered && r.lastRight && r.lastRight >= prevFrom;
  }).length;
  return { cur: cur, prev: prev, newMastered: newMastered };
}
function pointTrend(point) {
  var ids = {};
  activeQuestions().forEach(function (q) { if (pointOf(q) === point) ids[q.id] = 1; });
  var now = Date.now(), day = 86400000;
  function countWrong(from, to) {
    return studyLog.filter(function (x) { return ids[x.qid] && !x.correct && x.time >= from && x.time < to; }).length;
  }
  return { cur: countWrong(now - 7 * day, now + 1), prev: countWrong(now - 14 * day, now - 7 * day) };
}
function graphEdges(nodes) {
  var edges = [], seen = {}, chapterIdx = {};
  CHAPTERS.forEach(function (c, i) { chapterIdx[c.id] = i; });
  function add(a, b, type, label) {
    var key = [a, b].sort().join('|') + '|' + type;
    if (a === b || seen[key]) return;
    seen[key] = 1;
    edges.push({ a: a, b: b, type: type, label: label });
  }
  nodes.forEach(function (n, i) {
    nodes.slice(i + 1).forEach(function (m) {
      var shared = n.chapterIds.filter(function (c) { return m.chapterIds.indexOf(c) >= 0; });
      if (shared.length) { add(n.point, m.point, '同章节', chapterOf({ chapterId: shared[0] }).name); return; }
      var adjacent = false;
      n.chapterIds.forEach(function (c1) {
        m.chapterIds.forEach(function (c2) {
          if (Math.abs((chapterIdx[c1] || 0) - (chapterIdx[c2] || 0)) === 1) adjacent = true;
        });
      });
      if (adjacent) { add(n.point, m.point, '相邻章节', '知识点递进'); return; }
      if (n.hot && m.hot) add(n.point, m.point, '同为高频', '建议一起复习');
    });
  });
  return edges.slice(0, 36);
}
function knowledgeSvg(nodes, edges) {
  if (!nodes.length) return '<div class="empty small">当前筛选下没有可展示的知识点。</div>';
  var W = 760, H = 520, cx = 380, cy = 240;
  var R = Math.min(190, 70 + nodes.length * 11);
  var pos = {};
  nodes.forEach(function (n, i) {
    var ang = -Math.PI / 2 + i * 2 * Math.PI / nodes.length;
    pos[n.point] = { x: cx + Math.round(R * Math.cos(ang)), y: cy + Math.round(R * Math.sin(ang)) };
  });
  var lines = edges.map(function (e) {
    var a = pos[e.a], b = pos[e.b];
    if (!a || !b) return '';
    var cls = e.type === '同为高频' ? 'kg-edge hot' : (e.type === '相邻章节' ? 'kg-edge adj' : 'kg-edge');
    return '<line class="' + cls + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '">' +
      '<title>' + esc(e.a + ' ↔ ' + e.b + '：' + e.type + '（' + e.label + '）') + '</title></line>';
  }).join('');
  var circles = nodes.map(function (n) {
    var pt = pos[n.point];
    var cls = 'kg-node' + (n.hot ? ' hot' : '') + (n.weak ? ' weak' : '') +
      (n.mastered > 0 && !n.pending ? ' mastered' : '') + (mapView.selected === n.point ? ' selected' : '');
    var rr = 13 + Math.min(13, n.totalWrong * 2);
    var label = n.point.length > 7 ? n.point.slice(0, 6) + '…' : n.point;
    return '<g class="' + cls + '" data-act="map-node" data-point="' + esc(n.point) + '">' +
      '<title>' + esc(n.point) + '：累计错 ' + n.totalWrong + ' 次，待复习 ' + n.pending + ' 题，已掌握 ' + n.mastered + ' 题</title>' +
      '<circle cx="' + pt.x + '" cy="' + pt.y + '" r="' + rr + '"></circle>' +
      '<text class="kg-num" x="' + pt.x + '" y="' + (pt.y + 4) + '" text-anchor="middle">' + n.totalWrong + '</text>' +
      '<text class="kg-label" x="' + pt.x + '" y="' + (pt.y + rr + 16) + '" text-anchor="middle">' + esc(label) + '</text></g>';
  }).join('');
  var legend = '<div class="kg-legend small muted">' +
    '<span><i class="kg-key hot"></i>高频错误（累计错≥3）</span>' +
    '<span><i class="kg-key weak"></i>薄弱 / 重点</span>' +
    '<span><i class="kg-key mastered"></i>已掌握</span>' +
    '<span>数字＝累计错误次数 · 点节点查看分组</span></div>';
  return '<svg class="kg-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="知识点拓扑图">' + lines + circles + '</svg>' + legend;
}
function reviewSuggestions(agg, stage, photoCount) {
  var tips = [];
  var hot = agg.filter(function (a) { return a.hot; }).slice(0, 3);
  if (hot.length) tips.push('优先攻克 ' + hot.map(function (a) { return a.point + '（累计错 ' + a.totalWrong + ' 次）'; }).join('、') + '，用定向测试连续答对 3 次最有效。');
  var trends = agg.filter(function (a) { return a.totalWrong > 0 || a.mastered > 0; }).map(function (a) {
    return { a: a, t: pointTrend(a.point) };
  }).filter(function (x) { return x.t.prev > 0 && x.t.cur < x.t.prev; })
    .sort(function (x, y) { return (y.t.prev - y.t.cur) - (x.t.prev - x.t.cur); }).slice(0, 2);
  if (trends.length) tips.push('已经在变好：' + trends.map(function (x) { return x.a.point + '近 7 天少错 ' + (x.t.prev - x.t.cur) + ' 次'; }).join('、') + '，保持这个节奏。');
  var diff = stage.cur.accuracy - stage.prev.accuracy;
  if (stage.prev.attempts > 0 && diff > 0) tips.push('近 7 天正确率 ' + stage.cur.accuracy + '%，比前 7 天提升 ' + diff + ' 个百分点，方法对了就继续。');
  else if (stage.cur.attempts > 0) tips.push('近 7 天正确率 ' + stage.cur.accuracy + '%，先把基础题稳住，再攻高频错题。');
  if (stage.newMastered > 0) tips.push('这段时间新掌握 ' + stage.newMastered + ' 道题，是看得见的积累。');
  if (photoCount > 0) tips.push('还有 ' + photoCount + ' 道照片错题，建议考前用复习卷集中过一遍。');
  if (!tips.length) tips.push('现在数据还少，先做几道题；每一道错题都会被记下来，进步会慢慢显出来。');
  return tips;
}
function startPointTest(point) {
  var pool = wrongList().filter(function (q) { return pointOf(q) === point; });
  if (!pool.length) { toast('该知识点下没有待复习错题'); return; }
  startSession('target', pool);
}
function pageKnowledge() {
  var agg = pointAggregate();
  var stage = stageStats();
  var scoped = agg.filter(function (a) {
    if (mapView.scope === 'pending') return a.pending > 0;
    if (mapView.scope === 'key') return a.pending > 0 && (a.hot || a.starred > 0);
    return true;
  });
  var nodes = scoped.slice(0, parseInt(mapView.limit, 10) || 12);
  var edges = graphEdges(nodes);
  var photoCount = activeQuestions().filter(function (q) {
    var r = recOf(q.id);
    return q.type === 'image' && r.wrong > 0 && !r.mastered;
  }).length;
  var tips = reviewSuggestions(agg, stage, photoCount);
  var accDiff = stage.cur.accuracy - stage.prev.accuracy;
  var wrongDiff = stage.prev.wrong - stage.cur.wrong;
  var progressText = '近 7 天答对 ' + stage.cur.correct + ' 题（共 ' + stage.cur.attempts + ' 次作答）';
  if (wrongDiff > 0) progressText += '，错题比前 7 天少了 ' + wrongDiff + ' 次';
  if (accDiff > 0) progressText += '，正确率提升 ' + accDiff + ' 个百分点';
  if (stage.newMastered > 0) progressText += '，新掌握 ' + stage.newMastered + ' 道题';
  progressText += '。每一点积累，都会在这里留下来。';

  var groups = agg.map(function (a) {
    var pct = a.pending + a.mastered ? Math.round(a.mastered / (a.pending + a.mastered) * 100) : 0;
    var qs = a.ids.map(function (id) { return questions.find(function (q) { return q.id === id; }); })
      .filter(function (q) { if (!q) return false; var r = recOf(q.id); return r.wrong > 0 || r.mastered || r.starred; });
    return '<details class="kg-group"' + (mapView.selected === a.point ? ' open' : '') + '>' +
      '<summary><span class="kg-group-name">' + esc(a.point) + '</span>' +
      '<span class="tag ' + (a.hot ? 'red' : (a.weak ? 'amber' : '')) + '">' + (a.hot ? '高频' : (a.weak ? '薄弱/重点' : '正常')) + '</span>' +
      '<span class="kg-group-stat">待复习 ' + a.pending + ' 题 · 累计错 ' + a.totalWrong + ' 次 · 已掌握 ' + a.mastered + ' 题</span>' +
      '<span class="kg-group-bar"><i style="width:' + pct + '%"></i></span></summary>' +
      '<div class="kg-group-body">' +
      '<div class="small muted" style="margin-bottom:10px">掌握进度 ' + pct + '% · 涉及章节：' + esc(a.chapterNames.join('、')) + '</div>' +
      (qs.length ? qs.map(function (q) { return questionItem(q, true); }).join('') : '<div class="small muted">这个知识点下暂时没有需复习的题。</div>') +
      '<div class="row" style="margin-top:8px"><button class="btn btn-sm btn-primary" data-act="map-test-point" data-point="' + esc(a.point) + '">定向测试此知识点</button></div>' +
      '</div></details>';
  }).join('');

  return '' +
    '<div class="card"><div class="card-head"><div><div class="card-title">阶段性总结</div><div class="card-sub">对比近 7 天与前 7 天，看见真实变化</div></div><span class="tag green">点滴积累</span></div>' +
      '<div class="grid grid-4">' +
        metric('近 7 天作答', stage.cur.attempts + ' 次', '涉及 ' + stage.cur.distinct + ' 题', 'blue') +
        metric('近 7 天正确率', stage.cur.accuracy + '%', '前 7 天 ' + stage.prev.accuracy + '%', 'green') +
        metric('错题变化', (wrongDiff > 0 ? '少 ' + wrongDiff + ' 次' : (wrongDiff < 0 ? '多 ' + (-wrongDiff) + ' 次' : '持平')), '与前 7 天相比', wrongDiff > 0 ? 'green' : 'amber') +
        metric('新掌握题目', stage.newMastered + ' 题', '最近 14 天', 'amber') +
      '</div>' +
      '<div class="cheer">' + esc(progressText) + '</div>' +
    '</div>' +
    '<div class="card"><div class="card-head"><div class="card-title">复习建议</div><span class="card-sub">根据错题分布与变化趋势自动生成</span></div>' +
      '<ol class="kg-tips">' + tips.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ol>' +
    '</div>' +
    '<div class="card"><div class="card-head"><div><div class="card-title">知识点拓扑图</div><div class="card-sub">同章节 / 相邻章节 / 同为高频形成关联，鼠标悬停可看关系</div></div>' +
      '<div class="row">' +
        '<label class="field">范围<select id="kgScope">' +
          selectOpts([['all', '全部知识点'], ['pending', '仅未掌握'], ['key', '仅重点/高频']], mapView.scope) + '</select></label>' +
        '<label class="field">显示节点<select id="kgLimit">' +
          selectOpts([['8', '前 8 个'], ['12', '前 12 个'], ['20', '前 20 个']], mapView.limit) + '</select></label>' +
      '</div></div>' + knowledgeSvg(nodes, edges) + '</div>' +
    '<div class="card"><div class="card-head"><div><div class="card-title">按知识点分组</div><div class="card-sub">展开查看该知识点的每道错题，或直接发起定向测试</div></div>' +
      '<button class="btn btn-sm" data-act="goto-target">全部常错题测试</button></div>' +
      (groups || '<div class="empty"><div class="empty-title">还没有知识点数据</div>先去刷题中心做几道题，错题会自动按知识点聚合。</div>') +
    '</div>';
}

/* ---------- 计算专项定向出题（针对计算基础薄弱） ---------- */
var calcView = { category: 'all', difficulty: 'all', count: 10, weakFirst: true };
function calcPool(category, difficulty) {
  if (typeof CALC_QUESTIONS === 'undefined') return [];
  return CALC_QUESTIONS.filter(function (q) {
    var catOk = !category || category === 'all' || q.category === category;
    var difOk = !difficulty || difficulty === 'all' || String(q.difficulty) === difficulty;
    return catOk && difOk;
  });
}
// 按错题记录给题目排薄弱优先序：错得越多、越没掌握，排越前
function calcWeakRank(q) {
  var r = recOf(q.id);
  return (r.wrong || 0) * 3 + (r.attempts ? (r.attempts - (r.right || 0)) : 0) + (r.mastered ? -2 : 0);
}
function buildCalcQueue() {
  var pool = calcPool(calcView.category, calcView.difficulty);
  if (!pool.length) { toast('当前条件下没有计算题'); return null; }
  var arr = pool.slice();
  if (calcView.weakFirst) {
    arr.sort(function (a, b) { return calcWeakRank(b) - calcWeakRank(a); });
  } else {
    arr = shuffle(arr);
  }
  return arr.slice(0, Math.min(calcView.count, arr.length));
}
function startCalcCategory(cat) {
  calcView.category = cat;
  calcView.difficulty = 'all';
  render();
  var q = buildCalcQueue();
  if (q) startSession('calc', q);
}
function calcCategoryStats() {
  var map = {};
  if (typeof CALC_CATEGORIES !== 'undefined') {
    CALC_CATEGORIES.forEach(function (c) {
      var qs = calcPool(c.id, 'all');
      var wrong = 0, done = 0;
      qs.forEach(function (q) { var r = recOf(q.id); wrong += (r.wrong || 0); done += (r.attempts || 0); });
      map[c.id] = { total: qs.length, wrong: wrong, done: done };
    });
  }
  return map;
}
function pageCalc() {
  if (typeof CALC_QUESTIONS === 'undefined' || !CALC_QUESTIONS.length) {
    return '<div class="card empty"><div class="empty-title">计算专项题库未加载</div>请确认 js/calc-questions.js 存在。</div>';
  }
  var stats = calcCategoryStats();
  var catCards = (typeof CALC_CATEGORIES !== 'undefined' ? CALC_CATEGORIES : []).map(function (c) {
    var st = stats[c.id] || { total: 0, wrong: 0 };
    var cls = st.wrong >= 3 ? 'red' : (st.wrong > 0 ? 'amber' : 'blue');
    return '<div class="card" style="margin:0"><div class="card-title">' + esc(c.name) + '</div>' +
      '<div class="card-sub">' + esc(c.desc) + '</div>' +
      '<div class="stat-line" style="margin-top:8px"><span>共 ' + st.total + ' 题</span><span style="color:var(--' + cls + ')">累计错 ' + st.wrong + ' 次</span></div>' +
      '<div class="row" style="margin-top:10px"><button class="btn btn-sm btn-primary" data-act="start-calc-cat" data-cat="' + c.id + '">专练此类</button></div></div>';
  }).join('');
  var selectedCount = calcPool(calcView.category, calcView.difficulty).length;
  var catOpts = [['all', '全部类型']].concat((typeof CALC_CATEGORIES !== 'undefined' ? CALC_CATEGORIES : []).map(function (c) { return [c.id, c.name]; }));
  return '' +
    '<div class="card"><div class="card-head"><div><div class="card-title">计算专项 · 定向出题</div><div class="card-sub">老师反馈计算基础不扎实？按类型集中练，答案由数学运算唯一确定并逐题验算</div></div></div>' +
    '<div class="notice">用法：先从下面挑一个薄弱类型专练，或用“弱项优先”让错题多的类型自动排前面。答错会进错题本，可继续用“常错题定向测试”反复攻克。</div>' +
    '</div>' +
    '<div class="grid grid-3" style="margin-top:14px">' + catCards + '</div>' +
    '<div class="card" style="margin-top:14px"><div class="card-head"><div class="card-title">自由组卷</div><span class="card-sub">当前条件下 ' + selectedCount + ' 题可选</span></div>' +
    '<div class="row">' +
      '<label class="field">类型<select id="calcCat">' + selectOpts(catOpts, calcView.category) + '</select></label>' +
      '<label class="field">难度<select id="calcDiff">' + selectOpts([['all', '全部难度'], ['1', '基础'], ['2', '提升'], ['3', '挑战']], calcView.difficulty) + '</select></label>' +
      '<label class="field">题量<select id="calcCount">' + selectOpts([['10', '10 题'], ['20', '20 题'], ['30', '30 题']], String(calcView.count)) + '</select></label>' +
    '</div>' +
    '<div class="row" style="margin-top:12px"><label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" id="calcWeakFirst"' + (calcView.weakFirst ? ' checked' : '') + '> 弱项优先（错题多的先练）</label>' +
      '<button class="btn btn-primary" data-act="start-calc"' + (selectedCount ? '' : ' disabled') + '>开始计算专项</button></div>' +
    '</div>';
}
function pageTarget() {
  var list = wrongList();
  return '' +
    '<div class="card"><div class="card-head"><div><div class="card-title">常错题定向测试</div><div class="card-sub">把错题集中起来反复练，直到真正掌握</div></div></div>' +
    '<div class="grid grid-3">' +
      metric('可测试错题', list.length + ' 题', '当前勾选年级', 'red') +
      metric('其中重点复习', keyList().length + ' 题', '错误 2 次及以上', 'amber') +
      metric('已连续答对归档', masteredList().length + ' 题', '同类题连对 3 次', 'green') +
    '</div><div class="hr"></div>' +
    '<div class="notice">规则：在定向测试中，同一知识点连续答对 3 次，该知识点下的错题会自动归入“复习档案”；中途答错则连续计数清零。题目本身连续答对 3 次也会单独归档。错误累计 2 次及以上的题，会一直保留在期中期末重点复习题库中。</div>' +
    '</div>' +
    '<div class="card"><div class="card-head"><div class="card-title">发起测试</div></div><div class="row">' +
      '<label class="field">范围<select id="tScope"><option value="all">全部常错题</option><option value="key">仅高频错题（错≥2次）</option></select></label>' +
      '<label class="field">知识点<select id="tPoint"><option value="all">全部知识点</option>' + Object.keys(list.reduce(function (m, q) { m[pointOf(q)] = 1; return m; }, {})).map(function (p) { return '<option value="' + esc(p) + '">' + esc(p) + '</option>'; }).join('') + '</select></label>' +
      '<label class="field">题量<select id="tCount"><option value="10">10 题</option><option value="20" selected>20 题</option><option value="999">全部</option></select></label>' +
      '<button class="btn btn-primary" data-act="start-target"' + (list.length ? '' : ' disabled') + '>开始定向测试</button>' +
    '</div>' + (list.length ? '' : '<div class="notice" style="margin-top:14px">错题本为空，先去刷题中心积累错题。</div>') + '</div>';
}
function pageKey() {
  var list = keyList();
  var byGrade = {};
  list.forEach(function (q) { var g = gradeName(gradeOf(q)); (byGrade[g] = byGrade[g] || []).push(q); });
  return '' +
    '<div class="card"><div class="card-head"><div><div class="card-title">期中 / 期末重点复习题库</div><div class="card-sub">自动收录累计错误 2 次及以上的题目，建议考前集中复习</div></div>' +
      '<div class="row"><button class="btn btn-sm" data-act="goto-target">定向测试</button><button class="btn btn-sm" data-act="print">打印</button></div></div>' +
      (list.length ? Object.keys(byGrade).map(function (g) {
        return '<div class="card" style="background:var(--surface-2);box-shadow:none"><div class="card-title">' + esc(g) + ' · ' + byGrade[g].length + ' 题</div></div>' + byGrade[g].map(function (q) { return questionItem(q, true); }).join('');
      }).join('') : '<div class="empty"><div class="empty-title">暂时没有高频错题</div>同一道题错满 2 次后会自动进入这里。</div>') +
    '</div>';
}
function pageArchive() {
  var list = masteredList();
  return '<div class="card"><div class="card-head"><div><div class="card-title">复习档案 · 已掌握</div><div class="card-sub">同类题连续答对 3 次后归档；需要巩固可移回错题本</div></div><button class="btn btn-sm" data-act="print">打印</button></div>' +
    (list.length ? list.map(function (q) { return questionItem(q, true); }).join('') : '<div class="empty"><div class="empty-title">档案还是空的</div>在“常错题定向测试”中连续答对 3 次即可归档。</div>') + '</div>';
}
function pageStats() {
  var pool = activeQuestions();
  var total = 0, correct = 0, wrong = 0;
  pool.forEach(function (q) { var r = recOf(q.id); total += (r.right || 0) + (r.wrong || 0); correct += r.right || 0; wrong += r.wrong || 0; });
  var acc = total ? Math.round(correct / total * 100) : 0;
  var rows = GRADES.filter(function (g) { return settings.grades.indexOf(g.id) !== -1; }).map(function (g) {
    var arr = pool.filter(function (q) { return gradeOf(q) === g.id; });
    var t = 0, c = 0;
    arr.forEach(function (q) { var r = recOf(q.id); t += (r.right || 0) + (r.wrong || 0); c += r.right || 0; });
    return '<div class="stat-line"><span>' + g.name + '（' + arr.length + ' 题）</span><span>' + (t ? Math.round(c / t * 100) : 0) + '% · ' + t + ' 次作答</span></div>';
  }).join('');
  var recent = studyLog.slice(-12).reverse().map(function (x) {
    var q = questions.find(function (y) { return y.id === x.qid; });
    return '<div class="stat-line"><span>' + dateStr(x.time) + ' · ' + esc(q ? pointOf(q) : x.qid) + '（' + (x.mode === 'target' ? '定向' : (x.mode === 'calc' ? '计算' : '普通')) + '）</span><span style="color:' + (x.correct ? 'var(--green)' : 'var(--red)') + '">' + (x.correct ? '答对' : '答错') + '</span></div>';
  }).join('') || '<div class="small muted">暂无作答记录。</div>';
  return '' +
    '<div class="grid grid-4">' +
      metric('总作答次数', total + ' 次', '当前勾选年级', 'blue') +
      metric('正确率', acc + '%', '答对 ' + correct + ' / 答错 ' + wrong, 'green') +
      metric('错题数', wrongList().length + ' 题', '高频 ' + keyList().length + ' 题', 'red') +
      metric('掌握知识点', Object.keys(pointStats).filter(function (k) { return pointStats[k].mastered; }).length + ' 个', '连续答对 3 次达标', 'amber') +
    '</div>' +
    '<div class="grid grid-2">' +
      '<div class="card"><div class="card-head"><div class="card-title">各年级正确率</div></div>' + rows + '</div>' +
      '<div class="card"><div class="card-head"><div class="card-title">薄弱知识点 TOP 8</div></div>' + pointBars(wrongList(), 8) + '</div>' +
    '</div>' +
    '<div class="card"><div class="card-head"><div class="card-title">最近作答记录</div><span class="card-sub">保留最近 500 条</span></div>' + recent + '</div>';
}
function pageBank() {
  var used = 0;
  try { for (var k in localStorage) if (Object.prototype.hasOwnProperty.call(localStorage, k)) used += (localStorage[k] || '').length; } catch (e) { used = 0; }
  var realCount = questions.filter(isRealQuestion).length;
  var exampleCount = questions.length - realCount;
  var counts = GRADES.map(function (g) {
    var n = questions.filter(function (q) { return gradeOf(q) === g.id; }).length;
    return '<div class="stat-line"><span>' + g.name + '</span><span>' + n + ' 题</span></div>';
  }).join('');
  return '' +
    '<div class="grid grid-2">' +
      '<div class="card"><div class="card-head"><div class="card-title">题库概况</div><span class="card-sub">共 ' + questions.length + ' 题</span></div>' + counts +
        '<div class="stat-line"><span>实际录入题（照片 / 真题）</span><span>' + realCount + ' 题</span></div>' +
        '<div class="stat-line"><span>内置示例题</span><span>' + exampleCount + ' 题</span></div>' +
        '<div class="stat-line"><span>本地存储占用</span><span>约 ' + (used / 1024).toFixed(1) + ' KB</span></div>' +
        '<div class="row" style="margin-top:10px"><label class="field">题源偏好<select id="sourceMode">' +
          selectOpts([['all', '全部题目'], ['realFirst', '实际录入题优先'], ['real', '仅实际录入题']], sourceMode()) +
        '</select></label><span class="card-sub">选“仅实际录入题”后，刷题、错题本和定向测试都不再出现编撰的示例题。</span></div>' +
        '<div class="small muted" style="margin-top:8px">照片已压缩保存；如果占用接近浏览器上限，请导出备份后清理旧照片。</div>' +
        '<div class="hr"></div><div class="row"><button class="btn btn-sm" data-act="export">导出全部题目</button><button class="btn btn-sm" data-act="template">下载导入模板</button><button class="btn btn-sm btn-danger" data-act="reset-bank">恢复示例题库</button></div>' +
      '</div>' +
      '<div class="card"><div class="card-head"><div class="card-title">导入题目</div><span class="card-sub">追加或覆盖同 id 题目</span></div>' +
        '<div class="field" style="width:100%">粘贴 JSON 数组到下方（字段说明见规划说明）<textarea id="importText" placeholder=\'[{"id":"7s2-99","chapterId":"7s2","type":"choice","difficulty":1,"point":"有理数加减","stem":"题目内容","options":["A","B","C","D"],"answer":"A","analysis":"解析"}]\'></textarea></div>' +
        '<div class="row" style="margin-top:10px"><button class="btn btn-primary" data-act="import">导入题目</button><button class="btn" data-act="pick-file">选择 JSON 文件</button><button class="btn" data-act="pick-bank-html">从题库 HTML 导入</button><input type="file" id="importFile" accept=".json,application/json" style="display:none"><input type="file" id="bankHtmlFile" accept=".html,text/html" style="display:none"></div>' +
        '<div class="small muted" style="margin-top:8px">支持按题库技能生成的单文件 HTML 题库（window.QUESTIONS）；只追加不覆盖已有题目，答案留空的会标注“需核对原卷”。</div>' +
      '</div>' +
    '</div>' +
    '<div class="card"><div class="card-head"><div><div class="card-title">学习记录备份</div><div class="card-sub">错题、掌握状态、作答记录与年级设置都可以导出保存</div></div></div>' +
      '<div class="row"><button class="btn btn-primary" data-act="export-progress">导出学习记录</button></div>' +
      '<div class="field" style="width:100%;margin-top:12px">粘贴备份内容后恢复<textarea id="progressText" placeholder="在这里粘贴学习记录备份 JSON"></textarea></div>' +
      '<div class="row" style="margin-top:10px"><button class="btn" data-act="import-progress">恢复学习记录</button></div>' +
    '</div>';
}
function pageGuide() {
  return '' +
    '<div class="card"><div class="card-title">已实现的功能</div><p class="small muted">这是一个本地 PWA：电脑双击可用；手机 / iPad 通过同一 Wi-Fi 打开后可“添加到主屏幕”，像 APP 一样使用。数据保存在当前浏览器本地，不上传网络。</p>' +
      '<div class="grid grid-2" style="margin-top:14px">' +
        '<div>' +
          '<div class="guide-block"><h4>1. 刷题与答题交互</h4><ul><li>年级多选，章节 / 题型 / 难度 / 题量筛选</li><li>图形题附图解与“思路引导”，帮你看懂图，但不给答案</li><li>选择首次点选即锁定，不能改选，以第一次的选择计分</li><li>填空填完确认提交；图片 / 解答题提交后才显示答案并锁定，不能看完答案再改</li><li>答案统一在提交后提供；答错自动收集进错题本</li></ul></div>' +
          '<div class="guide-block"><h4>2. 照片错题录入</h4><ul><li>电脑打开摄像头实时预览拍照，手机 / iPad 用系统相机</li><li>也支持拖拽、从相册或文件选择；离开页面自动关闭摄像头</li><li>自动压缩后按章节和知识点归档，进入错题本和定向测试</li></ul></div>' +
          '<div class="guide-block"><h4>3. 定向测试与归档</h4><ul><li>一键测试全部常错题，可按知识点筛选</li><li>同类知识点连对 3 次自动归入复习档案</li><li>答错清零连续计数，题目连对 3 次也归档</li></ul></div>' +
        '</div>' +
        '<div>' +
          '<div class="guide-block"><h4>4. 孩子切换与改名</h4><ul><li>顶栏点姓名展开列表，可切换、新增孩子或点 ✎ 改名</li><li>名字旁输入后保存，顶栏和看板立即同步</li><li>每个孩子的错题、积分、照片和建议各自独立</li></ul></div>' +
          '<div class="guide-block"><h4>5. 错题管理与导出</h4><ul><li>按年级 / 章节 / 知识点 / 题型 / 错误次数 / 关键词组合筛选</li><li>可标记重点错题，错满 2 次也自动进重点</li><li>导出 JSON 或复习卷 HTML，支持打印答题卷 / 答案版</li></ul></div>' +
          '<div class="guide-block"><h4>6. 家长 / 老师看板</h4><ul><li>可切换查看任一孩子的基本信息与学习使用情况</li><li>查看近 7 天作答、薄弱知识点和最近记录</li><li>孩子端不显示家长 / 老师入口，后台入口是顶栏齿轮</li></ul></div>' +
          '<div class="guide-block"><h4>7. 鼓励与互动</h4><ul><li>每答完一题：配插画和一句贴合情况的鼓励，答对夸思路、答错给台阶</li><li>连对 2 / 3 / 5 题、错题逆袭、计算专项各有专属鼓励语和插画</li><li>每轮结束按成绩给大鼓励卡：满分皇冠、高分奖杯、进步星星、困难时暖心陪伴</li><li>同桌竞技：两人轮流答题比得分；积分兑换背景、发饰、徽章，装扮自己的形象</li></ul></div>' +
          '<div class="guide-block"><h4>8. 知识点图谱</h4><ul><li>按知识点分组错题，显示掌握进度与关联章节</li><li>拓扑图标出高频、薄弱和已掌握节点</li><li>自动生成简洁复习建议与阶段进步总结</li></ul></div>' +
          '<div class="guide-block"><h4>9. 数据与备份</h4><ul><li>正确率、作答记录、薄弱知识点排行</li><li>题库与学习记录分别支持 JSON 导出 / 恢复</li></ul></div>' +
          '<div class="guide-block"><h4>10. 真题录入与题源</h4><ul><li>教材真题来自北师大版课本例题，带教材章节与页码来源标注，自动算作真题</li><li>教材题答案来自教材解答或严格验算；照片录入答案留空会标注需核对原卷</li><li>内置 105 题是示例题，可在题库管理设为仅实际录入题只看真题</li><li>支持导入技能题库 HTML（window.QUESTIONS），只追加不覆盖</li><li>公式按规范显示水平分数、上下标，答案与解析禁止编造</li><li>内置题逐题验算审核，三视图、等腰、相似等图形题配图解并校正解析</li></ul></div>' +
          '<div class="guide-block"><h4>11. 计算专项（基础不扎实专用）</h4><ul><li>针对计算薄弱定向出题：有理数运算、乘方符号、整式加减、方程、幂运算、整式乘法六类</li><li>30 道题答案全部经脚本独立验算，确保不出错题</li><li>可“专练某一类”，或在自由组卷时勾选“弱项优先”，错题多的类型自动排前面</li><li>专项答错同样进错题本，可继续用常错题定向测试反复攻克</li></ul></div>' +
        '</div>' +
      '</div>' +
    '</div>' +
    '<div class="card"><div class="card-title">权限说明</div><p class="small muted">孩子端仅显示姓名切换，不展示家长 / 老师入口；后台入口为顶栏齿轮图标，切换身份需本地口令，主要用于避免孩子误改设置，不等于网络安全账号。当前未开启云服务，因此不同设备之间不会自动同步；如需真正多设备账号与权限，需要后续开启云端服务并发布到 HTTPS 域名。</p></div>' +
    '<div class="card"><div class="card-title">后续可扩展板块</div><ul class="small muted">' +
      '<li>试卷中心：单元卷、期中期末卷、限时模拟与自动阅卷。</li>' +
      '<li>知识点图谱：前置关系与掌握度雷达图。</li>' +
      '<li>家长周报：每周错题趋势导出与提醒。</li>' +
      '<li>云端同步：账号登录、多设备进度同步、老师端跨班查看。</li>' +
    '</ul></div>' +
    '<div class="card"><div class="card-title">题目数据字段</div><div class="small muted">' +
      'id · chapterId · type（choice/fill/solve/image）· difficulty · point · stem · options · answer · analysis · image（图片题压缩数据）· src（来源试卷）· srcNo（原卷题号）· score（分值）· note（需核对原卷等备注）· fig（真题配图）· mstem/mopts/mans/msol（公式显示字段）。<br>章节 id 见 js/data.js 中的 CHAPTERS。导入题目时 chapterId 必须已存在；答案不确定请留空并注明需核对原卷，不要编造。' +
    '</div></div>';
}
function buildPracticeQueue() {
  var ch = document.getElementById('fChapter').value;
  var type = document.getElementById('fType').value;
  var diff = document.getElementById('fDiff').value;
  var count = parseInt(document.getElementById('fCount').value, 10);
  var order = document.getElementById('fOrder').value;
  var pool = activeQuestions().filter(function (q) {
    return (ch === 'all' || q.chapterId === ch) && (type === 'all' || q.type === type) && (diff === 'all' || String(q.difficulty) === diff);
  });
  if (!pool.length) { toast('当前条件下没有题目'); return null; }
  var arr = order === 'seq' ? pool.slice().sort(function (a, b) { return a.id.localeCompare(b.id); }) : shuffle(pool);
  return arr.slice(0, count);
}
function buildTargetQueue() {
  var scope = document.getElementById('tScope').value;
  var point = document.getElementById('tPoint').value;
  var count = parseInt(document.getElementById('tCount').value, 10);
  var pool = wrongList().filter(function (q) {
    return (scope === 'all' || recOf(q.id).wrong >= 2) && (point === 'all' || pointOf(q) === point);
  });
  if (!pool.length) { toast('当前筛选条件下没有错题'); return null; }
  return shuffle(pool).slice(0, count);
}
function startSession(mode, queue) {
  session = { mode: mode, queue: queue.map(function (q) { return q.id; }), index: 0, revealed: false, selected: null, inputVal: '', answerShown: false, selfCorrect: null, results: [], newMastered: [] };
  currentPage = 'session';
  render();
}
function startDuel() {
  var nameA = (document.getElementById('duelA').value || '我').trim();
  var nameB = (document.getElementById('duelB').value || '同桌').trim();
  var source = document.getElementById('duelSource').value;
  var count = parseInt(document.getElementById('duelCount').value, 10);
  var pool = source === 'wrong' ? wrongList() : activeQuestions();
  if (!pool.length) { toast('没有可用题目，先去刷题或上传错题'); return; }
  rewards.duelNames = [nameA, nameB];
  save(STORE_REWARDS, rewards);
  session = {
    mode: 'duel', queue: shuffle(pool).slice(0, count).map(function (q) { return q.id; }),
    index: 0, revealed: false, selected: null, inputVal: '', answerShown: false, selfCorrect: null, results: [], newMastered: [],
    players: [nameA, nameB], scores: [0, 0]
  };
  currentPage = 'session';
  render();
}
function chosenAnswerText(q) {
  if (!q) return '';
  if (q.type === 'choice') {
    var key = session.selected || '';
    var idx = key ? key.charCodeAt(0) - 65 : -1;
    var text = idx >= 0 && q.options && q.options[idx] ? q.options[idx] : '';
    return '你的答案（首次选择）：' + (key || '未选择') + (text ? '（' + esc(text) + '）' : '');
  }
  if (q.type === 'fill') return '你的答案：' + ((session.inputVal || '').trim() ? esc(session.inputVal) : '未填写');
  return '你的判定：' + (session.selfCorrect ? '我答对了' : '我答错了');
}
function pageSession() {
  if (!session) return '<div class="card empty">会话已结束。</div>';
  if (session.index >= session.queue.length) return finishHtml();
  var q = questions.find(function (x) { return x.id === session.queue[session.index]; });
  if (!q) { session.index++; return pageSession(); }
  var r = recOf(q.id);
  var p = pointStats[pointOf(q)] || { streak: 0 };
  var modeLabel = session.mode === 'target' ? '定向测试' : (session.mode === 'duel' ? '同桌竞技' : (session.mode === 'calc' ? '计算专项' : '刷题练习'));
  var duelInfo = '';
  if (session.mode === 'duel') {
    var player = session.index % 2;
    duelInfo = '<div class="duel-score"><div><div class="duel-name">' + esc(session.players[0]) + '</div><div class="duel-num">' + (session.scores[0] || 0) + '</div></div>' +
      '<div class="duel-vs">VS</div><div><div class="duel-name">' + esc(session.players[1]) + '</div><div class="duel-num">' + (session.scores[1] || 0) + '</div></div></div>' +
      '<div><span class="turn-pill">轮到 ' + esc(session.players[player]) + ' 作答</span></div>';
  }
  var head = '<div class="card"><div class="qtop"><div><span class="tag blue">' + esc(gradeName(gradeOf(q))) + '</span><span class="tag">' + esc(chapterOf(q).name) + '</span><span class="tag purple">' + esc(pointOf(q)) + '</span><span class="tag">' + diffLabel(q.difficulty) + '</span>' +
    (r.wrong ? '<span class="tag red">历史错误 ' + r.wrong + ' 次</span>' : '') + '</div>' +
    '<div class="card-sub">' + modeLabel + ' · ' + (session.index + 1) + ' / ' + session.queue.length + '</div></div>' + duelInfo +
    '<div class="progress-line" style="margin:12px 0 4px"><i style="width:' + Math.round(session.index / session.queue.length * 100) + '%"></i></div>' +
    (session.mode === 'target' ? '<div class="small muted" style="margin-top:8px">当前知识点连对进度：' + (p.streak || 0) + ' / 3</div>' : '') +
    (qPhoto(q) ? '<img class="q-photo" src="' + esc(qPhoto(q)) + '">' : '') +
    '<div class="stem">' + (q.stem ? fmtQ(q, 'stem') : '请看图片作答') + '</div>' + renderDiagram(q);
  var body = '';
  if (q.type === 'choice') {
    body = (q.options || []).map(function (o, i) {
      var key = String.fromCharCode(65 + i);
      var picked = session.selected === key;
      var cls = 'option';
      if (picked && !session.revealed) cls += ' selected';
      if (session.revealed) {
        if (key === q.answer) cls += ' correct';
        if (picked) cls += (key === q.answer ? ' picked' : ' wrong picked');
        cls += ' disabled';
      }
      return '<div class="' + cls + '" data-act="opt" data-opt="' + key + '"><span class="key">' + key + '</span><span>' + fmtOpt(q, i) + '</span>' +
        (picked ? '<span class="pick-mark">' + (session.revealed ? '你选的' : '已选') + '</span>' : '') + '</div>';
    }).join('');
    if (!session.revealed) {
      body += '<div class="answer-status' + (session.selected ? ' has' : '') + '" id="answerStatus">' +
        (session.selected ? '已锁定首次选择：<b>' + esc(session.selected) + '</b> · 选定后不可修改，以第一次的选择计分' : '请选择一个答案 · 选定后即锁定，不能更改，请想好再选') + '</div>' +
        '<div class="row" style="margin-top:10px"><button class="btn btn-primary" data-act="submit-choice"' + (session.selected ? '' : ' disabled') + '>确认并提交</button></div>';
    }
  } else if (q.type === 'fill') {
    var hasInput = !!(session.inputVal || '').trim();
    body = '<div class="field" style="width:100%">输入答案<input type="text" id="answerInput" class="' + (hasInput ? 'has-value' : '') + '" value="' + esc(session.inputVal) + '" placeholder="填写结果" autocomplete="off"' + (session.revealed ? ' disabled' : '') + '></div>' +
      (session.revealed ? '' :
        '<div class="answer-status' + (hasInput ? ' has' : '') + '" id="answerStatus">' +
        (hasInput ? '已填写：<b>' + esc(session.inputVal) + '</b> · 可继续修改，确认无误后提交' : '请先填写答案，输入内容会实时显示') + '</div>' +
        '<div class="row" style="margin-top:10px"><button class="btn btn-primary" data-act="submit-fill"' + (hasInput ? '' : ' disabled') + '>确认并提交</button>' +
        '<button class="btn" data-act="clear-answer" id="clearAnswerBtn"' + (hasInput ? '' : ' hidden') + '>清空重填</button></div>');
  } else {
    var hasText = !!(session.inputVal || '').trim();
    var label = q.type === 'image' ? '写出答案或思路（可选）' : '写出解题过程（可选）';
    body = '<div class="field" style="width:100%">' + label + '<textarea id="answerInput" class="' + (hasText ? 'has-value' : '') + '" placeholder="在这里写出你的解答"' + (session.revealed || session.answerShown ? ' disabled' : '') + '>' + esc(session.inputVal) + '</textarea></div>' +
      (session.revealed ? '' :
        '<div class="answer-status' + (hasText ? ' has' : '') + '" id="answerStatus">' + (hasText ? '已写入你的解答 · 点“提交并查看答案”后锁定，不能再改' : '先写出自己的思路，提交后才会显示参考答案') + '</div>' +
        '<div class="row" style="margin-top:10px">' +
        (session.answerShown
          ? '<button class="btn btn-green" data-act="self" data-ok="1">对照答案后：我答对了</button><button class="btn btn-danger" data-act="self" data-ok="0">对照答案后：我答错了</button>'
          : '<button class="btn btn-primary" data-act="show-answer">提交并查看答案</button>') +
        '<button class="btn" data-act="clear-answer" id="clearAnswerBtn"' + (hasText ? '' : ' hidden') + '>清空重写</button></div>' +
        (session.answerShown ? '<div class="answer-preview"><b>参考答案</b><div>' + (q.answer ? fmtQ(q, 'answer') : '请对照图片核对') + '</div>' + (q.analysis ? '<div class="small muted">解析：' + fmtQ(q, 'analysis') + '</div>' : '') + (q.note ? '<div class="small muted">备注：' + esc(q.note) + '</div>' : '') + '</div>' : ''));
  }
  var fb = '';
  if (session.revealed) {
    var ok = session.lastCorrect;
    var extra = session.mode === 'target' ? ('　同类知识点连对 ' + ((pointStats[pointOf(q)] || {}).streak || 0) + ' / 3') : '';
    fb = '<div class="feedback ' + (ok ? 'ok' : 'no') + '"><b>' + (ok ? '回答正确' : '回答错误') + extra + '</b>' +
      '<div>' + chosenAnswerText(q) + ' · 以第一次作答计分</div>' +
      '正确答案：' + (q.answer ? fmtQ(q, 'answer') : '请对照图片核对') + '<br>解析：' + (q.analysis ? fmtQ(q, 'analysis') : '暂无解析，建议请家长或老师讲解。') + (q.note ? '<br>备注：' + esc(q.note) : '') + '</div>' +
      cheerForQuestion(q, ok) +
      '<div class="row" style="margin-top:14px"><button class="btn btn-primary" data-act="next">' + (session.index + 1 >= session.queue.length ? '查看结果' : '下一题') + '</button></div>';
  }
  return head + body + fb + '</div>';
}
function finishHtml() {
  var s = session;
  if (s.mode === 'duel') {
    var a = s.scores[0] || 0, b = s.scores[1] || 0;
    var resultText = a > b ? (s.players[0] + ' 赢啦！') : (a < b ? (s.players[1] + ' 这次领先，下一轮再比！') : '平局，你们都很棒！');
    return '<div class="card"><div class="card-title">同桌竞技结束</div>' +
      '<div class="duel-score"><div><div class="duel-name">' + esc(s.players[0]) + '</div><div class="duel-num">' + a + '</div></div><div class="duel-vs">VS</div><div><div class="duel-name">' + esc(s.players[1]) + '</div><div class="duel-num">' + b + '</div></div></div>' +
      cheerCard({ art: (a === b ? 'rainbow' : 'trophy'), big: true, tone: 'ok', kicker: '一起过关最开心',
        text: resultText + ' 重要的是一起认真过关。', sub: '认真比输赢更值得开心，下一局继续。' }) +
      '<div class="hr"></div><div class="row"><button class="btn btn-primary" data-act="goto-home">返回面板</button><button class="btn" data-act="again">再来一局</button><button class="btn" data-act="goto-duel">重新约战</button></div></div>';
  }
  var right = s.results.filter(function (x) { return x.correct; }).length;
  var wrong = s.results.length - right;
  var acc = s.results.length ? Math.round(right / s.results.length * 100) : 0;
  var wrongQs = s.results.filter(function (x) { return !x.correct; }).map(function (x) { return questions.find(function (q) { return q.id === x.qid; }); }).filter(Boolean);
  return '<div class="card"><div class="card-title">本轮测试完成 · ' + esc(currentName()) + '辛苦啦</div>' +
    cheerForFinish(s) +
    '<div class="grid grid-4" style="margin-top:14px">' +
      metric('作答', s.results.length + ' 题', s.mode === 'target' ? '定向测试' : (s.mode === 'calc' ? '计算专项' : '普通练习'), 'blue') +
      metric('正确率', acc + '%', '答对 ' + right + ' 题', 'green') +
      metric('错题', wrong + ' 题', s.mode === 'target' ? '继续留在测试库' : '已自动收入错题本', 'red') +
      metric('新归档', s.newMastered.length + ' 题', '连续答对达标', 'amber') +
      '</div>' +
      (wrongQs.length ? '<div class="hr"></div><div class="small muted">本轮错题</div>' + wrongQs.map(function (q) { return '<div class="list-item" style="margin-top:8px"><div class="list-stem">' + esc(q.stem || '请看图片') + '</div><div class="small">正确答案：' + esc(q.answer || '请对照图片') + '</div></div>'; }).join('') : '') +
      '<div class="hr"></div><div class="row"><button class="btn btn-primary" data-act="goto-home">返回面板</button><button class="btn" data-act="again">再刷一轮</button><button class="btn" data-act="goto-target">常错题定向测试</button><button class="btn" data-act="goto-key">查看重点复习</button></div></div>';
}
function applyAnswer(q, correct) {
  if (session.mode === 'duel') {
    var player = session.index % 2;
    if (correct) {
      session.scores[player] = (session.scores[player] || 0) + 1;
      if (player === 0) addPoints(1, '竞技答对');
    }
    session.results.push({ qid: q.id, correct: !!correct, player: player });
    if (session.index === session.queue.length - 1 && player === 0 && (session.scores[0] || 0) > (session.scores[1] || 0)) addPoints(8, '竞技获胜');
    session.lastCorrect = !!correct;
    session.revealed = true;
    render();
    return;
  }
  var r = recOf(q.id);
  r.attempts = (r.attempts || 0) + 1;
  var wasMastered = r.mastered;
  var masteredBefore = session.newMastered.length;
  if (correct) {
    r.right = (r.right || 0) + 1;
    r.lastRight = Date.now();
    addPoints(2, '答对题目');
    if (session.mode === 'target') {
      r.streak = (r.streak || 0) + 1;
      var pt = pointOf(q);
      pointStats[pt] = pointStats[pt] || { streak: 0, mastered: false };
      pointStats[pt].streak = (pointStats[pt].streak || 0) + 1;
      if (pointStats[pt].streak >= 3) {
        pointStats[pt].mastered = true;
        activeQuestions().forEach(function (o) {
          if (pointOf(o) === pt && recOf(o.id).wrong > 0 && !recOf(o.id).mastered) {
            progress[o.id].mastered = true;
            if (session.newMastered.indexOf(o.id) === -1) session.newMastered.push(o.id);
          }
        });
      }
      if (r.streak >= 3 && r.wrong > 0 && !r.mastered) {
        r.mastered = true;
        if (session.newMastered.indexOf(q.id) === -1) session.newMastered.push(q.id);
      }
    }
  } else {
    r.wrong = (r.wrong || 0) + 1;
    r.lastWrong = Date.now();
    r.streak = 0;
    r.mastered = false;
    var p = pointOf(q);
    if (pointStats[p]) pointStats[p].streak = 0;
    if (wasMastered) {
      var idx = session.newMastered.indexOf(q.id);
      if (idx !== -1) session.newMastered.splice(idx, 1);
    }
  }
  progress[q.id] = r;
  studyLog.push({ qid: q.id, correct: !!correct, mode: session.mode, time: Date.now() });
  if (studyLog.length > 500) studyLog = studyLog.slice(-500);
  save(STORE_P, progress);
  save(STORE_PT, pointStats);
  save(STORE_LOG, studyLog);
  if (session.newMastered.length > masteredBefore) {
    addPoints(10 * (session.newMastered.length - masteredBefore), '错题归档');
  }
  var todayKey = new Date().toDateString();
  var todayCount = studyLog.filter(function (x) { return new Date(x.time).toDateString() === todayKey; }).length;
  if (rewards.dailyAwarded !== todayKey && todayCount >= (settings.dailyGoal || 20)) {
    rewards.dailyAwarded = todayKey;
    addPoints(5, '完成每日目标');
  }
  session.lastCorrect = !!correct;
  session.revealed = true;
  session.results.push({ qid: q.id, correct: !!correct });
  render();
}
function revealAnswer(correct) {
  if (!session || session.revealed) return;
  var q = questions.find(function (x) { return x.id === session.queue[session.index]; });
  if (q) applyAnswer(q, correct);
}
function handlePhotoFiles(files) {
  var arr = Array.prototype.slice.call(files || []).filter(function (f) { return /^image\//.test(f.type); });
  if (!arr.length) { toast('请选择 JPG 或 PNG 图片'); return; }
  toast('正在压缩并添加图片…');
  Promise.all(arr.map(function (f) { return compressImage(f, 1400, 0.72); })).then(function (datas) {
    datas.forEach(function (d) { photoDrafts.push({ data: d }); });
    render();
    toast('已添加 ' + datas.length + ' 张图片，请填写题目信息');
  }).catch(function () { toast('图片处理失败，请换一张试试'); });
}

document.addEventListener('click', function (e) {
  var nav = e.target.closest('.nav-item[data-page]');
  if (nav) { setPage(nav.getAttribute('data-page')); return; }
  var chip = e.target.closest('[data-grade]');
  if (chip) {
    var gid = chip.getAttribute('data-grade');
    var i = settings.grades.indexOf(gid);
    if (i === -1) settings.grades.push(gid);
    else if (settings.grades.length > 1) settings.grades.splice(i, 1);
    else { toast('至少保留一个年级'); return; }
    settings.grades.sort(function (a, b) { return GRADES.findIndex(function (g) { return g.id === a; }) - GRADES.findIndex(function (g) { return g.id === b; }); });
    save(STORE_S, settings);
    render();
    return;
  }
  var kidToggle = e.target.closest('#kidSwitcher [data-act="kid-toggle"]');
  if (kidToggle) {
    kidMenuOpen = !kidMenuOpen;
    if (!kidMenuOpen) kidForm = null;
    renderKidSwitcher();
    return;
  }
  var kidSelect = e.target.closest('#kidSwitcher [data-act="kid-select"]');
  if (kidSelect) { switchChild(kidSelect.getAttribute('data-id')); return; }
  var adminBtn = e.target.closest('[data-act="admin-open"]');
  if (adminBtn) {
    var panel = document.getElementById('adminPanel');
    if (panel) panel.hidden = false;
    return;
  }
  var roleBtn = e.target.closest('#roleSwitch [data-role]');
  if (roleBtn) {
    var want = roleBtn.getAttribute('data-role');
    if (want === 'child') { role = 'child'; }
    else {
      var pin = prompt('请输入' + (want === 'parent' ? '家长' : '老师') + '密码');
      if (pin === null) return;
      if (pin !== pins[want]) { toast('密码不正确'); return; }
      role = want;
    }
    save(STORE_ROLE, role);
    viewUid = role === 'child' ? null : (activeUser ? activeUser.id : null);
    currentPage = role === 'parent' ? 'parent' : (role === 'teacher' ? 'teacher' : 'home');
    var rolePanel = document.getElementById('adminPanel'); if (rolePanel) rolePanel.hidden = true;
    render();
    return;
  }
  var el = e.target.closest('[data-act]');
  if (!el) return;
  var act = el.getAttribute('data-act');
  var id = el.getAttribute('data-id');

  if (act === 'kid-add') { addChild(); }
  else if (act === 'kid-rename') { startRename(id); }
  else if (act === 'kid-form-save') { saveKidForm(); }
  else if (act === 'kid-form-cancel') { cancelKidForm(); }
  else if (act === 'dash-child') { viewUid = el.value; render(); }
  else if (act === 'dash-rename') {
    var ti = document.getElementById('dashRename');
    var newName = String((ti && ti.value) || '').trim().slice(0, 16);
    if (!newName) { toast('请输入孩子名字'); return; }
    var ctxR = dashboardCtx();
    var acc = accounts.list.find(function (u) { return u.id === ctxR.uid; });
    if (acc) { acc.name = newName; saveRaw(STORE_USERS, accounts); }
    render();
    toast('名字已保存');
  }
  else if (act === 'toggle-star') {
    progress[id] = progress[id] || recOf(id);
    progress[id].starred = !progress[id].starred;
    save(STORE_P, progress);
    toast(progress[id].starred ? '已标记为重点错题' : '已取消重点标记');
    render();
  }
  else if (act === 'wrong-apply') { applyWrongFilter(); }
  else if (act === 'wrong-reset') { resetWrongFilter(); }
  else if (act === 'wrong-export-json') { exportWrong(wrongFiltered(), 'json'); }
  else if (act === 'wrong-export-html') { exportWrong(wrongFiltered(), 'html'); }
  else if (act === 'wrong-print') { printWrong(); }
  else if (act === 'map-node') { mapView.selected = el.getAttribute('data-point'); render(); }
  else if (act === 'map-test-point') { startPointTest(el.getAttribute('data-point')); }
  else if (act === 'admin-close') {
    var pnl = document.getElementById('adminPanel'); if (pnl) pnl.hidden = true;
  }
  else if (act === 'opt') {
    if (session && !session.revealed && !session.selected) { session.selected = el.getAttribute('data-opt'); render(); }
    else if (session && !session.revealed && session.selected) { toast('已锁定首次选择，不能改选；确认无误请提交'); }
  } else if (act === 'submit-choice') {
    if (!session || session.revealed || !session.selected) return;
    var q1 = questions.find(function (x) { return x.id === session.queue[session.index]; });
    revealAnswer(session.selected === q1.answer);
  } else if (act === 'submit-fill') {
    if (!session || session.revealed) return;
    var inp = document.getElementById('answerInput');
    var q2 = questions.find(function (x) { return x.id === session.queue[session.index]; });
    var typed = inp ? inp.value : '';
    if (!(typed || '').trim()) { toast('请先填写答案'); return; }
    session.inputVal = typed;
    revealAnswer(answerMatches(typed, q2.answer));
  } else if (act === 'clear-answer') {
    if (session && !session.revealed) { session.inputVal = ''; render(); }
  } else if (act === 'show-answer') {
    if (session && !session.revealed) { session.answerShown = true; render(); }
  } else if (act === 'self') {
    if (!session || session.revealed || !session.answerShown) return;
    session.selfCorrect = el.getAttribute('data-ok') === '1';
    revealAnswer(session.selfCorrect);
  } else if (act === 'next') {
    if (session) { session.index++; session.revealed = false; session.selected = null; session.inputVal = ''; session.answerShown = false; session.selfCorrect = null; render(); }
  } else if (act === 'start-practice') {
    var queue = buildPracticeQueue();
    if (queue) startSession('practice', queue);
  } else if (act === 'start-target') {
    var tq = buildTargetQueue();
    if (tq) startSession('target', tq);
  } else if (act === 'start-duel') {
    startDuel();
  } else if (act === 'take-photo') {
    startCamera();
  } else if (act === 'take-photo-native') {
    document.getElementById('cameraInput').click();
  } else if (act === 'camera-capture') {
    captureCamera();
  } else if (act === 'camera-close') {
    stopCamera();
    render();
  } else if (act === 'pick-photo') {
    var pInput = document.getElementById('photoInput');
    if (pInput) pInput.click();
    else document.getElementById('importFile').click();
  } else if (act === 'remove-photo') {
    photoDrafts.splice(parseInt(el.getAttribute('data-index'), 10), 1);
    render();
  } else if (act === 'save-photos') {
    stopCamera();
    var chapterId = document.getElementById('pChapter').value;
    var pointText = (document.getElementById('pPoint').value || '').trim() || '拍照错题';
    var wrongTimes = parseInt(document.getElementById('pWrong').value, 10) || 1;
    var stemText = (document.getElementById('pStem').value || '').trim();
    var answerText = (document.getElementById('pAnswer').value || '').trim();
    var analysisText = (document.getElementById('pAnalysis').value || '').trim();
    var srcText = (document.getElementById('pSrc') && document.getElementById('pSrc').value || '').trim();
    var srcNoText = (document.getElementById('pSrcNo') && document.getElementById('pSrcNo').value || '').trim();
    var stamp = Date.now();
    photoDrafts.forEach(function (d, i) {
      var nid = 'photo-' + stamp + '-' + i;
      questions.push({
        id: nid, chapterId: chapterId, type: 'image', difficulty: 1, point: pointText,
        stem: stemText || '试卷 / 作业错题（见图片）', options: null,
        answer: answerText, analysis: analysisText, image: d.data,
        src: srcText, srcNo: srcNoText, score: '', note: answerText ? '' : '需核对原卷'
      });
      progress[nid] = { wrong: wrongTimes, right: 0, streak: 0, mastered: false, lastWrong: Date.now(), attempts: 0 };
    });
    save(STORE_Q, questions); save(STORE_P, progress);
    toast('已保存 ' + photoDrafts.length + ' 道照片错题');
    photoDrafts = [];
    setPage('wrong');
  } else if (act === 'buy' || act === 'equip') {
    var item = SHOP_ITEMS.find(function (x) { return x.id === id; });
    if (!item) return;
    rewards.owned = rewards.owned || [];
    rewards.equipped = rewards.equipped || {};
    if (act === 'buy') {
      if (rewards.owned.indexOf(id) === -1) {
        if ((rewards.points || 0) < item.price) { toast('积分还不够，再刷几道题吧'); return; }
        addPoints(-item.price, '兑换 ' + item.name);
        rewards.owned.push(id);
      }
      rewards.equipped[item.cat] = id;
      toast('已兑换并使用 ' + item.name);
    } else {
      rewards.equipped[item.cat] = id;
      toast('已使用 ' + item.name);
    }
    save(STORE_REWARDS, rewards);
    render();
  } else if (act === 'save-goal') {
    var goal = parseInt(document.getElementById('setGoal').value, 10);
    if (!goal || goal < 1) { toast('目标要大于 0'); return; }
    var ctxGoal = dashboardCtx();
    ctxGoal.settings.dailyGoal = goal;
    persistSlot();
    if (ctxGoal.uid === (activeUser && activeUser.id)) settings = ctxGoal.settings;
    toast('目标已保存'); render();
  } else if (act === 'save-pins') {
    pins = {
      parent: document.getElementById('pinParent').value.trim() || '1234',
      teacher: document.getElementById('pinTeacher').value.trim() || '5678'
    };
    saveRaw(STORE_PIN, pins); toast('密码已保存');
  } else if (act === 'parent-award') {
    addPointsToCtx(dashboardCtx(), 10, '家长奖励'); toast('已奖励 10 积分'); render();
  } else if (act === 'save-note') {
    var notePoint = el.getAttribute('data-point');
    var noteIdx = el.getAttribute('data-index');
    var taNote = document.getElementById('note-' + noteIdx);
    var ctxNote = dashboardCtx();
    ctxNote.teacherNotes[notePoint] = taNote ? taNote.value : '';
    persistSlot();
    if (ctxNote.uid === (activeUser && activeUser.id)) teacherNotes = ctxNote.teacherNotes;
    toast('讲解建议已保存');
  } else if (act === 'goto-parent') { setPage('parent'); }
  else if (act === 'goto-teacher') { setPage('teacher'); }
  else if (act === 'goto-photo') { setPage('photo'); }
  else if (act === 'goto-duel') { setPage('duel'); }
  else if (act === 'again') {
    if (session && session.mode === 'duel') {
      session = { mode: 'duel', queue: session.queue, index: 0, revealed: false, selected: null, inputVal: '', results: [], newMastered: [], players: session.players, scores: [0, 0] };
      render();
    } else if (session) {
      startSession(session.mode, shuffle(session.queue.map(function (qid) { return questions.find(function (q) { return q.id === qid; }); }).filter(Boolean)));
    }
  } else if (act === 'redo') {
    var q3 = questions.find(function (x) { return x.id === id; });
    if (q3) startSession('target', [q3]);
  } else if (act === 'master') {
    progress[id] = progress[id] || recOf(id);
    progress[id].mastered = true;
    save(STORE_P, progress); toast('已归入复习档案'); render();
  } else if (act === 'unmaster') {
    progress[id] = progress[id] || recOf(id);
    progress[id].mastered = false; progress[id].streak = 0;
    save(STORE_P, progress); toast('已移回错题本'); render();
  } else if (act === 'remove-rec') {
    if (confirm('删除这道题的所有作答记录？')) { delete progress[id]; save(STORE_P, progress); render(); }
  } else if (act === 'print') {
    window.print();
  } else if (act === 'export' || act === 'template') {
    var data = act === 'export' ? questions : [questions[0] || {
      id: 'demo-1', chapterId: '7s2', type: 'choice', difficulty: 1, point: '有理数加减',
      stem: '示例题干', options: ['选项A', '选项B', '选项C', '选项D'], answer: 'A', analysis: '示例解析',
      src: '七上期中卷', srcNo: '12', score: 4, note: '', mstem: ''
    }];
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = act === 'export' ? '初中数学题库.json' : '题库导入模板.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  } else if (act === 'export-progress') {
    var backup = { progress: progress, pointStats: pointStats, studyLog: studyLog, settings: settings, rewards: rewards, teacherNotes: teacherNotes };
    var b2 = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    var a2 = document.createElement('a');
    a2.href = URL.createObjectURL(b2);
    a2.download = '数学刷题库-学习记录备份.json';
    a2.click();
    setTimeout(function () { URL.revokeObjectURL(a2.href); }, 1000);
  } else if (act === 'import-progress') {
    var ptext = document.getElementById('progressText').value.trim();
    if (!ptext) { toast('请先粘贴学习记录备份'); return; }
    try {
      var backup2 = JSON.parse(ptext);
      if (!backup2 || typeof backup2 !== 'object' || !backup2.progress) throw new Error('格式不对');
      progress = backup2.progress || {};
      pointStats = backup2.pointStats || {};
      studyLog = backup2.studyLog || [];
      settings = backup2.settings || settings;
      rewards = backup2.rewards || rewards;
      teacherNotes = backup2.teacherNotes || teacherNotes;
      rewards.equipped = rewards.equipped || { bg: '', hat: '', badge: '' };
      rewards.owned = rewards.owned || [];
      rewards.history = rewards.history || [];
      save(STORE_P, progress); save(STORE_PT, pointStats); save(STORE_LOG, studyLog); save(STORE_S, settings); save(STORE_REWARDS, rewards); save(STORE_NOTES, teacherNotes);
      toast('学习记录已恢复');
      render();
    } catch (err2) { toast('恢复失败：备份格式不正确'); }
  } else if (act === 'pick-bank-html') {
    document.getElementById('bankHtmlFile').click();
  } else if (act === 'pick-file') {
    document.getElementById('importFile').click();
  } else if (act === 'import') {
    var text = document.getElementById('importText').value.trim();
    if (!text) { toast('请先粘贴题目 JSON'); return; }
    try {
      var arr = JSON.parse(text);
      if (!Array.isArray(arr)) throw new Error('不是数组');
      var okCount = 0;
      arr.forEach(function (q, i) {
        if (!q || !q.chapterId || !q.stem) return;
        if (!CHAPTERS.find(function (c) { return c.id === q.chapterId; })) return;
        q.id = q.id || ('imp-' + Date.now() + '-' + i);
        q.type = q.type || 'choice';
        q.difficulty = q.difficulty || 1;
        q.point = q.point || '未分类';
        q.analysis = q.analysis || '暂无解析';
        q.options = q.options || null;
        if (!q.answer) q.note = q.note || '需核对原卷';
        var idx = questions.findIndex(function (x) { return x.id === q.id; });
        if (idx === -1) questions.push(q); else questions[idx] = q;
        okCount++;
      });
      save(STORE_Q, questions);
      toast('成功导入 ' + okCount + ' 题');
      render();
    } catch (err) { toast('导入失败：JSON 格式不正确'); }
  } else if (act === 'reset-bank') {
    if (confirm('恢复为内置示例题库？你自行导入的题目将被移除，错题记录保留。')) {
      questions = JSON.parse(JSON.stringify(DEFAULT_QUESTIONS));
      save(STORE_Q, questions); render(); toast('已恢复示例题库');
    }
  } else if (act === 'goto-home') { setPage('home'); }
  else if (act === 'goto-practice') { setPage('practice'); }
  else if (act === 'goto-target') { setPage('target'); }
  else if (act === 'goto-calc') { setPage('calc'); }
  else if (act === 'start-calc') {
    calcView.category = document.getElementById('calcCat').value;
    calcView.difficulty = document.getElementById('calcDiff').value;
    calcView.count = parseInt(document.getElementById('calcCount').value, 10) || 10;
    var cw = document.getElementById('calcWeakFirst');
    calcView.weakFirst = !!(cw && cw.checked);
    var cq = buildCalcQueue();
    if (cq) startSession('calc', cq);
  }
  else if (act === 'start-calc-cat') { startCalcCategory(el.getAttribute('data-cat')); }
  else if (act === 'goto-key') { setPage('key'); }
  else if (act === 'goto-knowledge') { setPage('knowledge'); }
  else if (act === 'goto-wrong' || act === 'goto-stats') {
    if (role !== 'child' && viewUid && activeUser && viewUid !== activeUser.id) switchChild(viewUid);
    setPage(act === 'goto-wrong' ? 'wrong' : 'stats');
  }
});

document.addEventListener('input', function (e) {
  if (e.target.id === 'kidNameInput' && kidForm) { kidForm.value = e.target.value; return; }
  if (!session) return;
  if (e.target.id !== 'answerInput') return;
  if (session.revealed || session.answerShown) return; // 提交后锁定，改答案无效
  session.inputVal = e.target.value;
  var has = !!(session.inputVal || '').trim();
  if (e.target.classList) e.target.classList.toggle('has-value', has);
  var q = questions.find(function (x) { return x.id === session.queue[session.index]; });
  var selfGraded = q && q.type !== 'choice' && q.type !== 'fill';
  var status = document.getElementById('answerStatus');
  if (status) {
    if (status.classList) status.classList.toggle('has', has);
    status.innerHTML = has
      ? (selfGraded ? '已写入你的解答，可随时修改；写完后对照答案自评' : '已填写：<b>' + esc(session.inputVal) + '</b> · 可继续修改，确认无误后提交')
      : (selfGraded ? '可以先写出自己的思路，再对照答案自评' : '请先填写答案，输入内容会实时显示');
  }
  var submitBtn = document.querySelector('[data-act="submit-fill"]');
  if (submitBtn) submitBtn.disabled = !has;
  var clearBtn = document.getElementById('clearAnswerBtn');
  if (clearBtn) clearBtn.hidden = !has;
});
document.addEventListener('keydown', function (e) {
  if (e.target && e.target.id === 'kidNameInput' && kidForm) {
    if (e.key === 'Enter') { e.preventDefault(); saveKidForm(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelKidForm(); }
  }
});
document.addEventListener('change', function (e) {
  if (e.target.id === 'dashChild') { viewUid = e.target.value; render(); return; }
  if (e.target.id === 'kgScope') { mapView.scope = e.target.value; render(); return; }
  if (e.target.id === 'kgLimit') { mapView.limit = e.target.value; render(); return; }
  if (e.target.id === 'calcCat') { calcView.category = e.target.value; render(); return; }
  if (e.target.id === 'calcDiff') { calcView.difficulty = e.target.value; render(); return; }
  if (e.target.id === 'calcCount') { calcView.count = parseInt(e.target.value, 10) || 10; return; }
  if (e.target.id === 'sourceMode') { settings.sourceMode = e.target.value; save(STORE_S, settings); toast('题源偏好已保存'); render(); return; }
  if (e.target.id === 'bankHtmlFile' && e.target.files && e.target.files[0]) {
    var bhReader = new FileReader();
    bhReader.onload = function () {
      try {
        var res = importBankHtml(String(bhReader.result));
        toast('已追加 ' + res.added + ' 道真题' + (res.needCheck ? '，其中 ' + res.needCheck + ' 道答案需核对原卷' : '') + (res.skipped ? '，跳过 ' + res.skipped + ' 条' : ''));
        render();
      } catch (errBh) { toast('题库 HTML 导入失败：' + (errBh.message || '格式不正确')); }
    };
    bhReader.readAsText(e.target.files[0], 'utf-8');
    e.target.value = '';
  }
  if (e.target.id === 'importFile' && e.target.files && e.target.files[0]) {
    var reader = new FileReader();
    reader.onload = function () {
      var ta = document.getElementById('importText');
      if (ta) { ta.value = reader.result; toast('文件已载入，请点击“导入题目”'); }
    };
    reader.readAsText(e.target.files[0], 'utf-8');
    e.target.value = '';
  }
  if ((e.target.id === 'photoInput' || e.target.id === 'cameraInput') && e.target.files && e.target.files.length) {
    handlePhotoFiles(e.target.files);
    e.target.value = '';
  }
});
document.addEventListener('dragover', function (e) {
  var zone = e.target.closest && e.target.closest('#dropZone');
  if (zone) { e.preventDefault(); zone.classList.add('dragover'); }
});
document.addEventListener('dragleave', function (e) {
  var zone = e.target.closest && e.target.closest('#dropZone');
  if (zone) zone.classList.remove('dragover');
});
document.addEventListener('drop', function (e) {
  var zone = e.target.closest && e.target.closest('#dropZone');
  if (zone) {
    e.preventDefault();
    zone.classList.remove('dragover');
    handlePhotoFiles(e.dataTransfer.files);
  }
});

if ('serviceWorker' in navigator && window.location && window.location.protocol !== 'file:') {
  navigator.serviceWorker.register('./service-worker.js').catch(function () {});
}

ensureDefaultChild();
save(STORE_Q, questions);
render();
if (window.MathBankCloud && window.MathBankCloud.bootstrap) window.MathBankCloud.bootstrap();
