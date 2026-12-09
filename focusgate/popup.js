(() => {
  const $ = (id) => document.getElementById(id);
  const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
  let data = {};
  let minutes = 25;
  let stopArmed = null;

  async function load() {
    data = await chrome.storage.local.get(['settings', 'session', 'stats', 'log']);
    data.settings = { ...FG.DEFAULT_SETTINGS, ...(data.settings || {}) };
    render();
  }

  function render() {
    const now = new Date();
    $('date').textContent = `${now.getMonth() + 1}月${now.getDate()}日（${WEEKDAYS[now.getDay()]}）`;

    const active = FG.isActive(data.session);
    $('idle').hidden = active;
    $('active').hidden = !active;
    $('start').disabled = $('task').value.trim().length === 0;
    if (active) {
      $('curTask').textContent = data.session.task;
      renderClock();
    }

    // 今日の数字
    const stats = data.stats || {};
    const day = stats[FG.todayKey()] || {};
    const ytMin = Math.floor((day.ytSeconds || 0) / 60);
    $('sYt').textContent = ytMin;
    $('sFocus').textContent = day.focusMinutes || 0;
    $('sReturned').textContent = day.returned || 0;

    const limit = Number(data.settings.dailyLimitMin) || 0;
    $('limitRow').hidden = limit <= 0;
    if (limit > 0) {
      $('limitText').textContent = `${ytMin} / ${limit}分`;
      const bar = $('limitBar');
      bar.style.width = Math.min(100, (ytMin / limit) * 100) + '%';
      bar.classList.toggle('over', ytMin >= limit);
    }

    // 7日間
    const week = $('week');
    week.replaceChildren();
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now); d.setDate(now.getDate() - i);
      days.push({ d, min: Math.floor(((stats[FG.todayKey(d)] || {}).ytSeconds || 0) / 60) });
    }
    const max = Math.max(30, ...days.map((x) => x.min));
    days.forEach(({ d, min }, i) => {
      const col = document.createElement('div');
      col.className = 'col' + (i === 6 ? ' today' : '');
      col.title = `${d.getMonth() + 1}/${d.getDate()}：${min}分`;
      const b = document.createElement('div');
      b.className = 'b';
      b.style.height = Math.round((min / max) * 46) + 'px';
      const l = document.createElement('div');
      l.className = 'd';
      l.textContent = WEEKDAYS[d.getDay()];
      col.append(b, l);
      week.append(col);
    });

    // 理由メモ（新しい順に5件）
    const log = (data.log || []).slice(-5).reverse();
    const ul = $('log');
    ul.replaceChildren();
    $('logEmpty').hidden = log.length > 0;
    for (const e of log) {
      const li = document.createElement('li');
      const t = document.createElement('span'); t.className = 't'; t.textContent = e.title || '(タイトル不明)';
      const r = document.createElement('div'); r.className = 'r'; r.textContent = '理由：' + e.reason;
      const at = new Date(e.at);
      const m = document.createElement('div'); m.className = 'm';
      m.textContent = `${at.getMonth() + 1}/${at.getDate()} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')} · ${e.task}`;
      li.append(t, r, m);
      ul.append(li);
    }

    // 設定
    document.querySelectorAll('[data-key]').forEach((el) => { el.checked = !!data.settings[el.dataset.key]; });
    if (document.activeElement !== $('dailyLimitMin')) $('dailyLimitMin').value = limit;
  }

  function renderClock() {
    const s = data.session;
    if (!FG.isActive(s)) return;
    const left = s.endAt - Date.now();
    $('clock').textContent = FG.fmtClock(left);
    const total = s.endAt - s.startAt;
    $('progress').style.width = Math.min(100, ((total - left) / total) * 100) + '%';
  }

  // ---- 開始 ----
  const taskEl = $('task');
  taskEl.addEventListener('input', () => { $('start').disabled = taskEl.value.trim().length === 0; });
  taskEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('start').click(); }
  });
  $('durations').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-min]');
    if (!b) return;
    minutes = Number(b.dataset.min);
    $('durations').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  });
  $('start').addEventListener('click', async () => {
    const task = taskEl.value.trim();
    if (!task) return;
    $('start').disabled = true;
    await chrome.runtime.sendMessage({ type: 'start', task, minutes });
    await load();
  });

  // ---- 途中でやめる（2回押し） ----
  $('stop').addEventListener('click', async () => {
    const btn = $('stop');
    if (!stopArmed) {
      btn.textContent = '本当にやめる？ もう一度押すと終了します';
      btn.classList.add('danger');
      stopArmed = setTimeout(() => {
        stopArmed = null;
        btn.textContent = '途中でやめる';
        btn.classList.remove('danger');
      }, 4000);
      return;
    }
    clearTimeout(stopArmed);
    stopArmed = null;
    btn.textContent = '途中でやめる';
    btn.classList.remove('danger');
    await chrome.runtime.sendMessage({ type: 'end' });
    await load();
  });

  // ---- 設定 ----
  async function saveSettings(patch) {
    data.settings = { ...data.settings, ...patch };
    await chrome.storage.local.set({ settings: data.settings });
    render();
  }
  document.querySelectorAll('[data-key]').forEach((el) => {
    el.addEventListener('change', () => saveSettings({ [el.dataset.key]: el.checked }));
  });
  $('dailyLimitMin').addEventListener('change', (e) => {
    const v = Math.max(0, Math.min(600, Math.round(Number(e.target.value) || 0)));
    saveSettings({ dailyLimitMin: v });
  });

  chrome.storage.onChanged.addListener((_, area) => { if (area === 'local') load(); });
  setInterval(() => {
    if (data.session && !FG.isActive(data.session)) load();
    else renderClock();
  }, 1000);

  load().then(() => { if (!FG.isActive(data.session)) taskEl.focus(); });
})();
