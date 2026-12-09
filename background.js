importScripts('shared.js');

const END_ALARM = 'fg-end';
const TICK_ALARM = 'fg-tick';
const KEEP_DAYS = 30;

// ---- ストレージ更新を直列化（複数タブから同時に来ても数がズレないように）----
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

function updateDay(mutator) {
  return serial(async () => {
    const { stats = {} } = await chrome.storage.local.get('stats');
    const key = FG.todayKey();
    const day = stats[key] || {};
    mutator(day);
    stats[key] = day;
    // 古い日付を捨てる
    const keys = Object.keys(stats).sort();
    while (keys.length > KEEP_DAYS) delete stats[keys.shift()];
    await chrome.storage.local.set({ stats });
  });
}

const inc = (day, k, n = 1) => { day[k] = (day[k] || 0) + n; };

// ---- 集中セッション ----
async function startSession(task, minutes) {
  const now = Date.now();
  const session = { task, minutes, startAt: now, endAt: now + minutes * 60000 };
  await chrome.storage.local.set({ session, allowed: {}, allowedHosts: {} });
  await chrome.alarms.create(END_ALARM, { when: session.endAt });
  await updateDay((d) => inc(d, 'sessions'));
  await updateBadge();
  return session;
}

async function endSession(completed) {
  const { session } = await chrome.storage.local.get('session');
  if (!session) return;
  const focusedMin = Math.round((Math.min(Date.now(), session.endAt) - session.startAt) / 60000);
  await chrome.storage.local.set({ session: null, allowed: {}, allowedHosts: {} });
  await chrome.alarms.clear(END_ALARM);
  await updateDay((d) => {
    inc(d, 'focusMinutes', Math.max(0, focusedMin));
    inc(d, completed ? 'completed' : 'gaveUp');
  });
  await updateBadge();
  if (completed) {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: '集中タイム終了',
      message: `「${session.task}」に${focusedMin}分集中しました。少し休憩しましょう。`
    });
  }
}

async function updateBadge() {
  const { session } = await chrome.storage.local.get('session');
  if (FG.isActive(session)) {
    const left = Math.ceil((session.endAt - Date.now()) / 60000);
    await chrome.action.setBadgeBackgroundColor({ color: '#2F5D4A' });
    await chrome.action.setBadgeText({ text: String(left) });
  } else {
    await chrome.action.setBadgeText({ text: '' });
  }
}

// アラームを取りこぼした場合（PCスリープ等）の保険
async function sweep() {
  const { session } = await chrome.storage.local.get('session');
  if (session && !FG.isActive(session)) await endSession(true);
  else await updateBadge();
}

// ---- ライフサイクル ----
chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...FG.DEFAULT_SETTINGS, ...(settings || {}) } });
  await chrome.alarms.create(TICK_ALARM, { periodInMinutes: 1 });
  await sweep();
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.alarms.create(TICK_ALARM, { periodInMinutes: 1 });
  await sweep();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === END_ALARM) await endSession(true);
  if (alarm.name === TICK_ALARM) await sweep();
});

// ---- メッセージ ----
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'start':
        return startSession(String(msg.task).slice(0, 80), Number(msg.minutes) || 25);
      case 'end':
        return endSession(false);
      case 'watch': { // 誘惑サイトを見ていた秒数（サイト別）
        const host = FG.normHost(msg.host);
        if (!host) return;
        return updateDay((d) => {
          d.sites = d.sites || {};
          inc(d.sites, host, Math.min(10, Number(msg.seconds) || 0));
        });
      }
      case 'stat':
        if (['returned', 'allowed', 'snoozed'].includes(msg.key)) {
          return updateDay((d) => inc(d, msg.key));
        }
        return;
      case 'log':
        return serial(async () => {
          const { log = [] } = await chrome.storage.local.get('log');
          log.push({ ...msg.entry, at: Date.now() });
          await chrome.storage.local.set({ log: log.slice(-100) });
        });
      case 'closeTab':
        await updateDay((d) => inc(d, 'returned'));
        if (sender.tab?.id != null) await chrome.tabs.remove(sender.tab.id);
        return;
    }
  })()
    .then((r) => sendResponse({ ok: true, result: r ?? null }))
    .catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});
