// ==UserScript==
// @name         FocusGate Lite（iPhone Safari版）
// @namespace    https://github.com/hiriazyuu/Focusgate
// @version      1.0.0
// @description  YouTubeやSNSを開く前に「いまやること」を見せて、一度だけ立ち止まらせる
// @author       Natsuki
// @match        *://*/*
// @run-at       document-start
// @inject-into  content
// @noframes
// @grant        GM.getValue
// @grant        GM.setValue
// ==/UserScript==

/*
 * FocusGate の iPhone 版です。Safari 拡張機能「Userscripts」（App Store・無料）で動きます。
 * PC版のようなポップアップが無いので、誘惑サイトを開いたときの確認画面から
 * 集中タイムを始めたり、休憩として少しだけ見たりできるようにしています。
 *
 * 設定はこのすぐ下の CONFIG を書き換えてください（Userscripts アプリで編集できます）。
 */

(async () => {
  'use strict';
  if (window.top !== window) return;

  // ===================== 設定 =====================
  const CONFIG = {
    // つい開いてしまうサイト。サブドメインも含みます。
    sites: [
      'youtube.com', 'x.com', 'twitter.com', 'instagram.com', 'tiktok.com',
      'facebook.com', 'threads.com', 'reddit.com', 'nicovideo.jp', 'twitch.tv',
      'netflix.com', 'abema.tv'
    ],
    // 集中タイムの対象： 'list' = 上の誘惑サイトだけ / 'all' = 下の許可サイト以外すべて
    scope: 'list',
    allowSites: ['google.com', 'github.com', 'qiita.com', 'zenn.dev', 'notion.so', 'claude.ai'],
    // 集中タイム外でも、誘惑サイトを開くたびに「ちょっと待って」を出す
    askEvenWithoutFocus: true,
    // 集中タイム外に「それでも見る」を選んだとき、次に聞くまでの分数
    breakMinutes: 15,
    // 集中タイムの長さの選択肢（分）
    durations: [15, 25, 50, 90],
    // 誘惑サイトの1日の上限（分）。0 = 上限なし
    dailyLimitMin: 60,
    // YouTube のおすすめ類を隠す
    youtube: { hideHome: true, hideRelated: true, hideShorts: true, hideEndscreen: true, hideComments: false }
  };
  // ===============================================

  // ---------- 小道具 ----------
  function normHost(input) {
    let s = String(input || '').trim().toLowerCase();
    if (!s) return '';
    try { s = new URL(s.includes('://') ? s : 'https://' + s).hostname; } catch { return ''; }
    s = s.replace(/^(www|m|mobile)\./, '').replace(/\.$/, '');
    return s === 'localhost' || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : '';
  }
  const matchHost = (host, list) => (list || []).find((d) => host === d || host.endsWith('.' + d)) || null;
  const todayKey = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function fmtClock(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }
  const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

  const HOST = normHost(location.hostname);
  if (!HOST) return;
  const IS_YT = !!matchHost(HOST, ['youtube.com']);
  // document-start では <html> がまだ無いことがあるので、毎回取りにいく
  const root = () => document.documentElement;

  const role = {
    distraction: !!matchHost(HOST, CONFIG.sites),
    focusTarget: CONFIG.scope === 'all' ? !matchHost(HOST, CONFIG.allowSites) : !!matchHost(HOST, CONFIG.sites)
  };
  if (!role.distraction && !role.focusTarget) return; // 関係ないサイトでは何もしない

  // ---------- 保存（Userscripts の GM API。値はJSON文字列で保存） ----------
  const store = {
    async get(key, fallback) {
      try {
        const raw = await GM.getValue(key);
        return raw === undefined || raw === null || raw === '' ? fallback : JSON.parse(raw);
      } catch { return fallback; }
    },
    async set(key, value) {
      try { await GM.setValue(key, JSON.stringify(value)); } catch { /* 保存できなくても画面は動かす */ }
    }
  };

  // session: 集中タイム / videos: 集中中に許可したYouTube動画 / passes: サイトごとの通行証
  const S = { session: null, videos: {}, passes: {}, stats: {}, snoozeUntil: 0 };

  async function load() {
    const [session, videos, passes, stats, snoozeUntil] = await Promise.all([
      store.get('session', null), store.get('videos', {}), store.get('passes', {}),
      store.get('stats', {}), store.get('snoozeUntil', 0)
    ]);
    Object.assign(S, { session, videos, passes, stats, snoozeUntil });
    if (S.session && S.session.endAt <= Date.now()) await finishSession(true);
  }

  async function bump(mutator) {
    const stats = await store.get('stats', {});
    const k = todayKey();
    const day = stats[k] || {};
    mutator(day);
    stats[k] = day;
    const keys = Object.keys(stats).sort();
    while (keys.length > 30) delete stats[keys.shift()];
    S.stats = stats;
    await store.set('stats', stats);
  }
  const today = () => S.stats[todayKey()] || {};
  const todayMinutes = () => Math.floor(Object.values(today().sites || {}).reduce((a, b) => a + b, 0) / 60);

  const isFocus = () => !!(S.session && S.session.endAt > Date.now());
  const pass = () => S.passes[HOST];
  const hasPass = () => !!(pass() && pass().until > Date.now());

  async function startSession(task, minutes) {
    const now = Date.now();
    S.session = { task, minutes, startAt: now, endAt: now + minutes * 60000 };
    S.videos = {};
    S.passes = {};
    await Promise.all([store.set('session', S.session), store.set('videos', {}), store.set('passes', {})]);
    await bump((d) => inc(d, 'sessions'));
  }

  let finishing = false;
  async function finishSession(completed) {
    if (finishing) return;
    finishing = true;
    try { await finishSessionInner(completed); } finally { finishing = false; }
  }
  async function finishSessionInner(completed) {
    const current = await store.get('session', null);
    if (!current) { S.session = null; return; }
    S.session = null;
    S.videos = {};
    S.passes = {};
    await Promise.all([store.set('session', null), store.set('videos', {}), store.set('passes', {})]);
    const min = Math.round((Math.min(Date.now(), current.endAt) - current.startAt) / 60000);
    await bump((d) => { inc(d, 'focusMinutes', Math.max(0, min)); inc(d, completed ? 'completed' : 'gaveUp'); });
  }

  async function grantPass(until, reason) {
    S.passes = { ...(await store.get('passes', {})), [HOST]: { until, reason, at: Date.now() } };
    await store.set('passes', S.passes);
    await bump((d) => inc(d, 'allowed'));
  }

  // ---------- 小さなDOMヘルパー ----------
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const c of kids.flat()) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  let sheet = null;
  function makeHost(id) {
    const host = document.createElement('div');
    host.id = id;
    host.setAttribute('style', 'all: initial !important;');
    const shadow = host.attachShadow({ mode: 'open' });
    try {
      if (!sheet) { sheet = new CSSStyleSheet(); sheet.replaceSync(UI_CSS); }
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      shadow.append(h('style', { text: UI_CSS }));
    }
    (document.body || root()).append(host);
    return { host, shadow };
  }

  // ---------- 関所 ----------
  let gate = null;
  function showGate(key, build, pauses = true) {
    if (gate && gate.key === key && gate.host.isConnected) return;
    hideGate();
    const { host, shadow } = makeHost('fg-gate');
    shadow.append(build());
    gate = { host, shadow, key, pauses };
    root().setAttribute('data-fg-locked', '');
    if (pauses) pauseMedia();
  }
  function hideGate() {
    if (!gate) return;
    gate.host.remove();
    gate = null;
    root().removeAttribute('data-fg-locked');
  }
  const pauseMedia = () => document.querySelectorAll('video, audio').forEach((v) => { if (!v.paused) v.pause(); });

  const remainSpan = (until) => h('span', { class: 'js-remain', 'data-until': String(until), text: fmtClock(until - Date.now()) });
  const backdrop = (...kids) => h('div', { class: 'backdrop' }, h('div', { class: 'card' }, ...kids));

  function statsLine() {
    const d = today();
    const parts = [`今日の誘惑サイト ${todayMinutes()}分`];
    if (d.returned) parts.push(`引き返した ${d.returned}回`);
    return h('div', { class: 'foot', text: parts.join(' · ') });
  }

  // 「戻る」：ほめてから、前のページ（なければ空白ページ）へ
  function leave() {
    bump((d) => inc(d, 'returned'));
    showGate('bye', () => backdrop(
      h('div', { class: 'big center', text: 'ナイス判断！' }),
      h('p', { class: 'sub center', text: isFocus() ? `「${S.session.task}」に戻りましょう。` : 'このタブは閉じてOKです。' })
    ));
    setTimeout(() => {
      if (history.length > 1) history.back();
      else location.replace('about:blank');
      // YouTube のように、戻ってもページが読み込み直されないサイト向け
      setTimeout(() => { if (gate && gate.key === 'bye') { hideGate(); evaluate(); } }, 900);
    }, 1200);
  }

  function leaveButton(label = 'やめておく') {
    return h('button', { class: 'btn primary', onclick: leave }, label);
  }

  function taskBlock() {
    return [
      h('div', { class: 'eyebrow' }, '集中タイム中 · 残り ', remainSpan(S.session.endAt)),
      h('div', { class: 'label' }, 'いまやること'),
      h('div', { class: 'task', text: S.session.task })
    ];
  }

  // 「必要なので見る」→ 理由を書いて5秒待つ
  function justifyFlow({ needLabel, confirmLabel, placeholder, onConfirm }) {
    const reason = h('textarea', { rows: '2', maxlength: '120', placeholder });
    const confirm = h('button', { class: 'btn secondary', disabled: true });
    let waitLeft = 5;
    const refresh = () => {
      const ok = reason.value.trim().length >= 4;
      confirm.disabled = !(ok && waitLeft <= 0);
      confirm.textContent = waitLeft > 0 ? `${waitLeft}秒まって考える…` : (ok ? confirmLabel : '理由を4文字以上書いてください');
    };
    reason.addEventListener('input', refresh);
    const box = h('div', { class: 'justify', hidden: true }, h('label', { class: 'label' }, 'どう役に立つ？ ひとことで'), reason, confirm);
    const needBtn = h('button', {
      class: 'btn ghost',
      onclick: () => {
        needBtn.remove();
        box.hidden = false;
        refresh();
        const t = setInterval(() => { waitLeft -= 1; refresh(); if (waitLeft <= 0) clearInterval(t); }, 1000);
      }
    }, needLabel);
    confirm.addEventListener('click', () => { if (!confirm.disabled) onConfirm(reason.value.trim()); });
    return { needBtn, box };
  }

  // 集中タイム外：誘惑サイトを開いたとき
  function buildEntryGate() {
    const expired = !!(pass() && pass().until <= Date.now() && Date.now() - pass().until < 30 * 60000);
    const task = h('textarea', { rows: '2', maxlength: '80', placeholder: '例：企画書の第2章を書き上げる' });
    let minutes = CONFIG.durations.includes(25) ? 25 : CONFIG.durations[0];
    const chips = h('div', { class: 'chips' }, CONFIG.durations.map((m) =>
      h('button', {
        type: 'button', class: m === minutes ? 'chip on' : 'chip',
        onclick: (e) => { minutes = m; chips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === e.currentTarget)); }
      }, `${m}分`)));
    const start = h('button', {
      class: 'btn secondary', disabled: true,
      onclick: async () => { await startSession(task.value.trim(), minutes); leave(); }
    }, '集中をはじめる');
    task.addEventListener('input', () => { start.disabled = !task.value.trim(); });

    const { needBtn, box } = justifyFlow({
      needLabel: 'それでも見る',
      confirmLabel: `${CONFIG.breakMinutes}分だけ見る`,
      placeholder: '例：休憩として好きな動画を1本だけ',
      onConfirm: async (reason) => {
        await grantPass(Date.now() + CONFIG.breakMinutes * 60000, reason);
        hideGate();
        evaluate();
      }
    });

    return backdrop(
      h('div', { class: 'eyebrow', text: expired ? `${CONFIG.breakMinutes}分たちました` : 'ちょっと待って' }),
      h('div', { class: 'big', text: expired ? 'そろそろ戻りませんか？' : `${HOST} を開こうとしています` }),
      h('p', { class: 'sub', text: 'いま本当に見たいもの？ やることがあるなら、先に始めましょう。' }),
      h('div', { class: 'actions' }, leaveButton(expired ? 'ここでやめる' : 'やめておく')),
      h('div', { class: 'section' }, h('label', { class: 'label' }, '集中タイムを始める'), task, chips, start),
      h('div', { class: 'section' }, needBtn, box),
      statsLine()
    );
  }

  // 集中タイム中：対象のサイトを開いたとき
  function buildSiteGate() {
    const { needBtn, box } = justifyFlow({
      needLabel: '必要なので開く',
      confirmLabel: '今回の集中タイム中は開く',
      placeholder: '例：資料に載せる事例を1つ探す',
      onConfirm: async (reason) => { await grantPass(S.session.endAt, reason); hideGate(); evaluate(); }
    });
    return backdrop(
      ...taskBlock(),
      h('div', { class: 'q' }, 'このサイトは、これに必要ですか？'),
      h('div', { class: 'video' }, h('b', { text: HOST }), document.title ? ` — ${document.title}` : ''),
      h('div', { class: 'actions' }, leaveButton('作業に戻る'), needBtn),
      box,
      statsLine()
    );
  }

  function videoTitle() {
    const el = document.querySelector('ytd-watch-metadata h1, .slim-video-metadata-title, .slim-video-information-title');
    return ((el?.textContent || document.title || '').trim()).replace(/\s*-\s*YouTube\s*$/, '');
  }

  function buildWatchGate(id) {
    const { needBtn, box } = justifyFlow({
      needLabel: '必要な動画なので見る',
      confirmLabel: 'この動画だけ見る',
      placeholder: '例：第2章で使うグラフの作り方を確認する',
      onConfirm: async (reason) => {
        S.videos = { ...(await store.get('videos', {})), [id]: { reason, at: Date.now() } };
        await store.set('videos', S.videos);
        await bump((d) => inc(d, 'allowed'));
        hideGate();
        evaluate();
      }
    });
    return backdrop(
      ...taskBlock(),
      h('div', { class: 'q' }, 'この動画は、これに必要ですか？'),
      h('div', { class: 'video js-title', text: videoTitle() }),
      h('div', { class: 'actions' }, leaveButton('作業に戻る'), needBtn),
      box,
      statsLine()
    );
  }

  function buildShortsGate() {
    return backdrop(
      ...taskBlock(),
      h('div', { class: 'q' }, 'ショートは集中タイム中は見られません。'),
      h('p', { class: 'sub' }, '1本だけのつもりが、いちばん止まらないのがショートです。'),
      h('div', { class: 'actions' }, leaveButton('作業に戻る')),
      statsLine()
    );
  }

  function buildHomeGate() {
    const input = h('input', { type: 'search', placeholder: '作業に必要な動画を検索', enterkeyhint: 'search' });
    const form = h('form', {
      class: 'search',
      onsubmit: (e) => {
        e.preventDefault();
        const q = input.value.trim();
        if (q) location.href = '/results?search_query=' + encodeURIComponent(q);
      }
    }, input, h('button', { class: 'btn secondary', type: 'submit' }, '検索'));
    return backdrop(
      ...taskBlock(),
      h('div', { class: 'q' }, '必要な動画があるなら、検索して直接さがしましょう。'),
      form,
      h('div', { class: 'actions' }, leaveButton('作業に戻る')),
      statsLine()
    );
  }

  function buildLimitGate() {
    return backdrop(
      h('div', { class: 'eyebrow', text: '今日の上限に届きました' }),
      h('div', { class: 'big', text: `今日の誘惑サイト ${todayMinutes()}分` }),
      h('p', { class: 'sub', text: `自分で決めた上限は ${CONFIG.dailyLimitMin}分 でした。いま本当に見たいですか？` }),
      h('div', { class: 'actions' },
        leaveButton('今日はここまでにする'),
        h('button', {
          class: 'btn ghost',
          onclick: async () => {
            S.snoozeUntil = Date.now() + 5 * 60000;
            await store.set('snoozeUntil', S.snoozeUntil);
            await bump((d) => inc(d, 'snoozed'));
            hideGate();
            evaluate();
          }
        }, 'あと5分だけ'))
    );
  }

  // ---------- 下に出る小さな表示（集中中・休憩中） ----------
  let pill = null;
  function showPill(kind) {
    const until = kind === 'focus' ? S.session.endAt : pass().until;
    const key = kind + until;
    if (pill && pill.key === key && pill.host.isConnected) return;
    hidePill();
    const { host, shadow } = makeHost('fg-pill');
    const label = kind === 'focus' ? S.session.task : '休憩中';
    const stop = h('button', { class: 'pill-stop', hidden: true }, '途中でやめる');
    let armed = false;
    stop.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!armed) { armed = true; stop.textContent = 'もう一度押すと終了'; return; }
      await finishSession(false);
      evaluate();
    });
    const bar = h('div', { class: 'pill' },
      h('span', { class: 'dot' + (kind === 'focus' ? '' : ' rest') }),
      h('span', { class: 'pill-task', text: label }),
      h('span', { class: 'pill-time' }, '残り ', remainSpan(until)),
      kind === 'focus' ? stop : null
    );
    if (kind === 'focus') bar.addEventListener('click', () => { stop.hidden = !stop.hidden; });
    shadow.append(bar);
    pill = { host, shadow, key };
  }
  function hidePill() { if (pill) { pill.host.remove(); pill = null; } }

  // ---------- YouTube のおすすめ類を隠す ----------
  const YT_FLAGS = { hideHome: 'hide-home', hideRelated: 'hide-related', hideShorts: 'hide-shorts', hideEndscreen: 'hide-endscreen', hideComments: 'hide-comments' };
  const YT_CSS = `
    html[data-fg-hide-home] ytd-browse[page-subtype="home"] ytd-rich-grid-renderer,
    html[data-fg-hide-home] ytd-browse[page-subtype="home"] #chips-wrapper,
    html[data-fg-hide-home] ytm-browse ytm-rich-grid-renderer,
    html[data-fg-hide-home] ytm-browse ytm-section-list-renderer,
    html[data-fg-hide-related] ytd-watch-flexy #related,
    html[data-fg-hide-related] ytd-watch-next-secondary-results-renderer,
    html[data-fg-hide-related] ytm-item-section-renderer[section-identifier="related-items"],
    html[data-fg-hide-related] ytm-single-column-watch-next-results-renderer ytm-item-section-renderer,
    html[data-fg-hide-endscreen] .ytp-endscreen-content,
    html[data-fg-hide-endscreen] .videowall-endscreen,
    html[data-fg-hide-endscreen] .ytp-ce-element,
    html[data-fg-hide-endscreen] .ytm-autonav-bar,
    html[data-fg-hide-shorts] ytd-reel-shelf-renderer,
    html[data-fg-hide-shorts] ytd-rich-shelf-renderer[is-shorts],
    html[data-fg-hide-shorts] grid-shelf-view-model,
    html[data-fg-hide-shorts] ytm-reel-shelf-renderer,
    html[data-fg-hide-shorts] ytm-shorts-lockup-view-model,
    html[data-fg-hide-shorts] ytm-pivot-bar-item-renderer:has(.pivot-shorts),
    html[data-fg-hide-comments] ytd-comments#comments,
    html[data-fg-hide-comments] ytm-comment-section-renderer { display: none !important; }
    html[data-fg-locked], html[data-fg-locked] body { overflow: hidden !important; }
  `;
  function injectPageCss() {
    const style = document.createElement('style');
    style.textContent = (IS_YT ? YT_CSS : '') + 'html[data-fg-locked], html[data-fg-locked] body { overflow: hidden !important; }';
    (document.head || root()).append(style);
    if (IS_YT) for (const [k, attr] of Object.entries(YT_FLAGS)) root().toggleAttribute('data-fg-' + attr, !!CONFIG.youtube[k]);
  }

  function ytPage() {
    const p = location.pathname;
    if (p === '/' || p === '') return { type: 'home' };
    if (p.startsWith('/shorts')) return { type: 'shorts' };
    if (p === '/watch') return { type: 'watch', id: new URLSearchParams(location.search).get('v') || '' };
    return { type: 'other' };
  }

  // ---------- 状態 → 画面 ----------
  function evaluate() {
    if (!document.body) return;
    if (gate && gate.key === 'bye') return; // 「ナイス判断」を表示中

    if (isFocus() && role.focusTarget) {
      if (IS_YT) {
        const pg = ytPage();
        if (pg.type === 'watch' && pg.id && !S.videos[pg.id]) showGate('watch:' + pg.id, () => buildWatchGate(pg.id));
        else if (pg.type === 'shorts') showGate('shorts', buildShortsGate);
        else if (pg.type === 'home') showGate('home', buildHomeGate, false);
        else hideGate();
      } else if (!hasPass()) {
        showGate('site', buildSiteGate);
      } else {
        hideGate();
      }
      showPill('focus');
      return;
    }

    if (!role.distraction) { hideGate(); hidePill(); return; }
    const limit = CONFIG.dailyLimitMin > 0 && todayMinutes() >= CONFIG.dailyLimitMin && Date.now() > S.snoozeUntil;
    if (limit) {
      showGate('limit', buildLimitGate);
      hidePill();
    } else if (CONFIG.askEvenWithoutFocus && !hasPass()) {
      showGate('entry' + (pass()?.until || ''), buildEntryGate);
      hidePill();
    } else {
      hideGate();
      if (hasPass()) showPill('rest'); else hidePill();
    }
  }

  // ---------- 定期処理 ----------
  let lastHref = '';
  let wasFocus = false;
  let hadPass = false;
  function tick() {
    const now = Date.now();
    for (const s of [gate?.shadow, pill?.shadow]) {
      s?.querySelectorAll('.js-remain').forEach((el) => { el.textContent = fmtClock(Number(el.dataset.until) - now); });
    }
    const t = gate?.shadow.querySelector('.js-title');
    if (t) { const vt = videoTitle(); if (vt && t.textContent !== vt) t.textContent = vt; }
    if (gate?.pauses) pauseMedia();

    // 時間切れ・URLの変化を見張る
    if (wasFocus && !isFocus()) finishSession(true).then(evaluate);
    else if (hadPass && !hasPass()) evaluate();
    else if (location.href !== lastHref) evaluate();
    wasFocus = isFocus();
    hadPass = hasPass();
    lastHref = location.href;
  }

  async function sync() {
    if (document.visibilityState !== 'visible') return;
    await load();
    evaluate();
  }

  function trackTime() {
    if (!role.distraction || document.visibilityState !== 'visible') return;
    if (gate && gate.pauses) return; // 関所で止まっている間は数えない
    bump((d) => { d.sites = d.sites || {}; inc(d.sites, HOST, 5); });
  }

  // 関所の表示中は、ページ側のショートカットキーを止める（外付けキーボード用）
  for (const type of ['keydown', 'keyup', 'keypress']) {
    window.addEventListener(type, (e) => { if (gate) e.stopImmediatePropagation(); }, true);
  }

  // ---------- 見た目（スマホ向け。Shadow DOM 内なのでページのCSSと干渉しない） ----------
  const UI_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    .backdrop, .pill {
      font-family: -apple-system, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", system-ui, sans-serif;
      color: #1F1E1C; -webkit-font-smoothing: antialiased; text-align: left; line-height: normal; letter-spacing: normal;
    }
    .backdrop {
      position: fixed; inset: 0; z-index: 2147483646; overflow-y: auto; -webkit-overflow-scrolling: touch;
      display: flex; align-items: flex-start; justify-content: center;
      padding: max(20px, env(safe-area-inset-top)) 14px max(20px, env(safe-area-inset-bottom));
      background: rgba(24, 23, 20, .9);
      -webkit-backdrop-filter: blur(14px) saturate(.6); backdrop-filter: blur(14px) saturate(.6);
    }
    .card {
      width: min(520px, 100%); margin: auto 0; background: #FBFAF7; border-radius: 22px;
      padding: 26px 22px 20px; box-shadow: 0 24px 80px rgba(0,0,0,.35);
    }
    .eyebrow { font-size: 13px; color: #2F5D4A; font-weight: 700; margin-bottom: 14px; font-variant-numeric: tabular-nums; }
    .label { display: block; font-size: 12px; color: #77736B; margin-bottom: 6px; }
    .task { font-size: 22px; font-weight: 700; line-height: 1.4; margin-bottom: 18px; word-break: break-word; }
    .big { font-size: 22px; font-weight: 700; line-height: 1.4; margin-bottom: 8px; word-break: break-word; }
    .center { text-align: center; }
    .q { font-size: 16px; font-weight: 700; line-height: 1.6; margin-bottom: 10px; }
    .sub { font-size: 14px; color: #5D5A53; line-height: 1.7; margin: 0 0 18px; }
    .video {
      font-size: 13px; color: #5D5A53; background: #F0EEE8; border-radius: 10px; word-break: break-word;
      padding: 10px 12px; margin-bottom: 18px; line-height: 1.5;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
    }
    .video b { color: #1F1E1C; }
    .video:empty { display: none; }
    .actions { display: flex; flex-direction: column; gap: 8px; }
    .btn {
      font: inherit; font-size: 16px; font-weight: 700; border-radius: 14px; border: 0; width: 100%;
      min-height: 50px; padding: 12px 16px; cursor: pointer; -webkit-appearance: none; appearance: none;
    }
    .primary { background: #2F5D4A; color: #fff; }
    .secondary { background: #1F1E1C; color: #fff; }
    .secondary:disabled { background: #D9D6CE; color: #77736B; }
    .ghost { background: transparent; color: #77736B; font-weight: 500; font-size: 14px; min-height: 44px; }
    .section { margin-top: 16px; padding-top: 16px; border-top: 1px solid #E6E3DC; display: grid; gap: 10px; }
    .justify { margin-top: 4px; display: grid; gap: 10px; }
    .justify[hidden], [hidden] { display: none !important; }
    /* iPhone は 16px 未満の入力欄にフォーカスすると画面が拡大されるので 16px にする */
    textarea, input[type=search] {
      font: inherit; font-size: 16px; width: 100%; border: 1.5px solid #D9D6CE; border-radius: 12px; margin: 0;
      padding: 11px 13px; background: #fff; color: #1F1E1C; resize: none; outline: none; -webkit-appearance: none; appearance: none;
    }
    textarea:focus, input[type=search]:focus { border-color: #2F5D4A; }
    .chips { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
    .chip {
      font: inherit; font-size: 14px; min-height: 40px; border-radius: 10px; border: 1.5px solid #E6E3DC;
      background: #fff; color: #1F1E1C; -webkit-appearance: none; appearance: none;
    }
    .chip.on { border-color: #2F5D4A; background: #E3EEE8; color: #2F5D4A; font-weight: 700; }
    .search { display: flex; gap: 8px; margin-bottom: 12px; }
    .search .btn { width: auto; flex: none; }
    .foot { margin-top: 16px; font-size: 12px; color: #2F5D4A; text-align: center; }
    .pill {
      position: fixed; left: 12px; right: 12px; bottom: max(12px, env(safe-area-inset-bottom)); z-index: 2147483645;
      display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; margin: 0 auto; max-width: 480px;
      background: rgba(31, 30, 28, .94); color: #fff; border-radius: 18px; padding: 11px 16px;
      font-size: 14px; box-shadow: 0 6px 24px rgba(0,0,0,.3); font-variant-numeric: tabular-nums;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #7FD1A6; flex: none; }
    .dot.rest { background: #E8B45A; }
    .pill-task { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 700; }
    .pill-time { flex: none; color: #BDB9AF; }
    .pill-stop {
      flex-basis: 100%; font: inherit; font-size: 14px; font-weight: 700; color: #F2B8A8; background: rgba(255,255,255,.08);
      border: 0; border-radius: 10px; min-height: 40px; -webkit-appearance: none; appearance: none;
    }
  `;

  // ---------- 起動 ----------
  await load();
  const start = () => {
    injectPageCss();
    wasFocus = isFocus();
    hadPass = hasPass();
    lastHref = location.href;
    evaluate();
    setInterval(tick, 500);
    setInterval(sync, 3000);
    setInterval(trackTime, 5000);
    document.addEventListener('visibilitychange', sync);
  };
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
