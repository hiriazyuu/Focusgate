(() => {
  'use strict';
  const FG = globalThis.FG;
  const root = document.documentElement;
  if (window.top !== window) return; // iframe の中では何もしない

  const FLAG_ATTRS = {
    hideHome: 'data-fg-hide-home',
    hideRelated: 'data-fg-hide-related',
    hideShorts: 'data-fg-hide-shorts',
    hideEndscreen: 'data-fg-hide-endscreen',
    hideComments: 'data-fg-hide-comments'
  };

  const HOST = FG.normHost(location.hostname);
  const IS_YOUTUBE = !!FG.matchHost(HOST, ['youtube.com']);

  const state = {
    settings: { ...FG.DEFAULT_SETTINGS },
    session: null,
    allowed: {},        // 集中中に許可したYouTube動画 { videoId: {...} }
    allowedHosts: {},   // 集中中に許可したサイト { host: {...} }
    snoozeUntil: 0,
    todaySeconds: 0,    // 今日の誘惑サイト合計
    returnedToday: 0,
    loaded: false
  };

  const timers = [];
  let lastHref = '';
  let autoplayHandledFor = '';

  // ---------- 拡張機能の生存チェック（拡張を再読み込みした後の古いタブ対策） ----------
  function extAlive() {
    try { return !!chrome.runtime?.id; } catch { return false; }
  }
  function shutdown() {
    timers.forEach(clearInterval);
    timers.length = 0;
  }
  function send(msg) {
    if (!extAlive()) { shutdown(); return Promise.resolve(); }
    try { return chrome.runtime.sendMessage(msg).catch(() => {}); } catch { return Promise.resolve(); }
  }

  const isFocus = () => FG.isActive(state.session);
  const remainingMs = () => (state.session ? state.session.endAt - Date.now() : 0);

  // ---------- このサイトの扱い ----------
  function siteRole() {
    const s = state.settings;
    const distraction = !!FG.matchHost(HOST, s.sites);
    const allowListed = !!FG.matchHost(HOST, s.allowSites);
    const focusTarget = s.scope === 'all' ? !allowListed : distraction;
    return { distraction, focusTarget };
  }

  // ---------- YouTube のページ種別 ----------
  function ytPage() {
    const p = location.pathname;
    if (p === '/' || p === '') return { type: 'home' };
    if (p.startsWith('/shorts')) return { type: 'shorts' };
    if (p === '/watch') return { type: 'watch', id: new URLSearchParams(location.search).get('v') || '' };
    return { type: 'other' };
  }

  function videoTitle() {
    const el = document.querySelector('ytd-watch-metadata h1, h1.ytd-watch-metadata, .slim-video-metadata-title');
    const t = (el?.textContent || document.title || '').trim();
    return t.replace(/\s*-\s*YouTube\s*$/, '');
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

  // Shadow DOM の中にUIを作る。スタイルは Constructable Stylesheet で入れるので、
  // <style> を禁止している厳しいCSPのサイトでも崩れない。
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
    (document.body || root).append(host);
    return { host, shadow };
  }

  // ---------- ゲート（全画面の関所） ----------
  let gate = null; // { host, shadow, key, pauses }
  function showGate(key, build, pauses = true) {
    if (gate && gate.key === key && gate.host.isConnected) return;
    hideGate();
    const { host, shadow } = makeHost('fg-gate');
    shadow.append(build());
    gate = { host, shadow, key, pauses };
    root.setAttribute('data-fg-locked', '');
    if (pauses) pauseMedia();
    const first = shadow.querySelector('[data-autofocus]');
    if (first) setTimeout(() => first.focus(), 30);
  }
  function hideGate() {
    if (!gate) return;
    gate.host.remove();
    gate = null;
    root.removeAttribute('data-fg-locked');
  }

  function pauseMedia() {
    document.querySelectorAll('video, audio').forEach((v) => { if (!v.paused) v.pause(); });
  }

  const remainSpan = () => h('span', { class: 'js-remain', text: FG.fmtClock(remainingMs()) });

  function closeButton(label = '閉じて作業に戻る') {
    return h('button', {
      class: 'btn primary',
      'data-autofocus': true,
      onclick: () => send({ type: 'closeTab' })
    }, label);
  }

  function taskBlock() {
    return [
      h('div', { class: 'eyebrow' }, '集中タイム中 · 残り ', remainSpan()),
      h('div', { class: 'label' }, 'いまやること'),
      h('div', { class: 'task', text: state.session.task })
    ];
  }

  function encouragement() {
    const n = state.returnedToday;
    return n > 0 ? h('div', { class: 'foot', text: `今日は ${n} 回、ここで引き返せています。` }) : null;
  }

  // 「必要なので見る」→ 理由を書いて5秒待つ、の共通部品
  function justifyFlow({ needLabel, confirmLabel, placeholder, onConfirm }) {
    const reason = h('textarea', { rows: '2', maxlength: '120', placeholder });
    const confirm = h('button', { class: 'btn secondary', disabled: true }, '');
    let waitLeft = 5;

    const refresh = () => {
      const okReason = reason.value.trim().length >= 4;
      confirm.disabled = !(okReason && waitLeft <= 0);
      confirm.textContent = waitLeft > 0 ? `${waitLeft}秒まって考える…` : (okReason ? confirmLabel : '理由を4文字以上書いてください');
    };
    reason.addEventListener('input', refresh);

    const box = h('div', { class: 'justify', hidden: true },
      h('label', { class: 'label' }, 'どう役に立つ？ ひとことで'),
      reason,
      confirm
    );

    const needBtn = h('button', {
      class: 'btn ghost',
      onclick: () => {
        needBtn.remove();
        box.hidden = false;
        reason.focus();
        refresh();
        const t = setInterval(() => {
          waitLeft -= 1;
          refresh();
          if (waitLeft <= 0) clearInterval(t);
        }, 1000);
      }
    }, needLabel);

    confirm.addEventListener('click', () => {
      if (!confirm.disabled) onConfirm(reason.value.trim());
    });

    return { needBtn, box };
  }

  function buildWatchGate(videoId) {
    const { needBtn, box } = justifyFlow({
      needLabel: '必要な動画なので見る',
      confirmLabel: 'この動画だけ見る',
      placeholder: '例：第2章で使うグラフの作り方を確認する',
      onConfirm: async (reason) => {
        const entry = { videoId, title: videoTitle(), task: state.session.task, reason };
        state.allowed = { ...state.allowed, [videoId]: { reason, at: Date.now() } };
        await chrome.storage.local.set({ allowed: state.allowed });
        send({ type: 'stat', key: 'allowed' });
        send({ type: 'log', entry });
        hideGate();
        document.querySelector('video')?.play().catch(() => {});
      }
    });

    return h('div', { class: 'backdrop' },
      h('div', { class: 'card' },
        ...taskBlock(),
        h('div', { class: 'q' }, 'この動画は、これに必要ですか？'),
        h('div', { class: 'video js-title', text: videoTitle() }),
        h('div', { class: 'actions' }, closeButton(), needBtn),
        box,
        encouragement()
      )
    );
  }

  function buildSiteGate() {
    const { needBtn, box } = justifyFlow({
      needLabel: '必要なので開く',
      confirmLabel: '今回の集中タイム中は開く',
      placeholder: '例：資料に載せる事例を1つ探す',
      onConfirm: async (reason) => {
        const entry = { host: HOST, title: document.title, task: state.session.task, reason };
        state.allowedHosts = { ...state.allowedHosts, [HOST]: { reason, at: Date.now() } };
        await chrome.storage.local.set({ allowedHosts: state.allowedHosts });
        send({ type: 'stat', key: 'allowed' });
        send({ type: 'log', entry });
        hideGate();
      }
    });

    // 全サイトモードでは、作業用のサイトをその場で「いつも許可」に追加できる（2回押し）
    let alwaysBtn = null;
    if (state.settings.scope === 'all') {
      let armed = false;
      alwaysBtn = h('button', {
        class: 'btn ghost small',
        onclick: async () => {
          if (!armed) {
            armed = true;
            alwaysBtn.textContent = `もう一度押すと「${HOST}」を許可サイトに追加します`;
            return;
          }
          const allowSites = [...new Set([...(state.settings.allowSites || []), HOST])];
          await chrome.storage.local.set({ settings: { ...state.settings, allowSites } });
        }
      }, '作業用のサイトなので、いつも許可する');
    }

    return h('div', { class: 'backdrop' },
      h('div', { class: 'card' },
        ...taskBlock(),
        h('div', { class: 'q' }, 'このサイトは、これに必要ですか？'),
        h('div', { class: 'video' }, h('b', { text: HOST }), document.title ? ` — ${document.title}` : ''),
        h('div', { class: 'actions' }, closeButton(), needBtn),
        box,
        alwaysBtn,
        encouragement()
      )
    );
  }

  function buildShortsGate() {
    return h('div', { class: 'backdrop' },
      h('div', { class: 'card' },
        ...taskBlock(),
        h('div', { class: 'q' }, 'ショートは集中タイム中は見られません。'),
        h('p', { class: 'sub' }, '1本だけのつもりが、いちばん止まらないのがショートです。'),
        h('div', { class: 'actions' }, closeButton()),
        encouragement()
      )
    );
  }

  function searchForm(placeholder) {
    const input = h('input', { type: 'search', placeholder, 'data-autofocus': true });
    return h('form', {
      class: 'search',
      onsubmit: (e) => {
        e.preventDefault();
        const q = input.value.trim();
        if (q) location.href = '/results?search_query=' + encodeURIComponent(q);
      }
    }, input, h('button', { class: 'btn secondary', type: 'submit' }, '検索'));
  }

  function buildHomeGate() {
    return h('div', { class: 'backdrop' },
      h('div', { class: 'card' },
        ...taskBlock(),
        h('div', { class: 'q' }, '必要な動画があるなら、検索して直接さがしましょう。'),
        searchForm('作業に必要な動画を検索'),
        h('div', { class: 'actions' }, closeButton()),
        encouragement()
      )
    );
  }

  function buildLimitGate() {
    const watched = Math.floor(state.todaySeconds / 60);
    const limit = state.settings.dailyLimitMin;
    return h('div', { class: 'backdrop' },
      h('div', { class: 'card' },
        h('div', { class: 'eyebrow', text: '今日の上限に届きました' }),
        h('div', { class: 'big', text: `今日の誘惑サイト ${watched}分` }),
        h('p', { class: 'sub', text: `自分で決めた上限は ${limit}分 でした。${HOST} を、いま本当に見たいですか？` }),
        h('div', { class: 'actions' },
          closeButton('今日はここまでにする'),
          h('button', {
            class: 'btn ghost',
            onclick: async () => {
              const until = Date.now() + 5 * 60000;
              state.snoozeUntil = until;
              await chrome.storage.local.set({ snoozeUntil: until });
              send({ type: 'stat', key: 'snoozed' });
              hideGate();
            }
          }, 'あと5分だけ')
        )
      )
    );
  }

  // ---------- 集中中の小さな表示 ----------
  let pill = null;
  function showPill() {
    if (!pill || !pill.host.isConnected) {
      pill = makeHost('fg-pill');
      pill.shadow.append(h('div', { class: 'pill' },
        h('span', { class: 'dot' }),
        h('span', { class: 'pill-task js-pilltask' }),
        h('span', { class: 'pill-time' }, '残り ', remainSpan())
      ));
    }
    pill.shadow.querySelector('.js-pilltask').textContent = state.session.task;
  }
  function hidePill() {
    if (pill) { pill.host.remove(); pill = null; }
  }

  // ---------- YouTubeのホームの代わりに出す「何しに来た？」パネル ----------
  let panel = null;
  const todayText = () => `今日の誘惑サイト：${Math.floor(state.todaySeconds / 60)}分`;
  function showPanel() {
    if (panel && panel.host.isConnected) return;
    panel = makeHost('fg-panel');
    panel.shadow.append(h('div', { class: 'panel' },
      h('div', { class: 'big', text: '何を探しに来ましたか？' }),
      h('p', { class: 'sub', text: 'おすすめは隠しています。目的があるなら、検索から。' }),
      searchForm('見たいものを検索'),
      h('div', { class: 'foot js-today', text: todayText() })
    ));
  }
  function hidePanel() {
    if (panel) { panel.host.remove(); panel = null; }
  }

  // ---------- 状態 → 画面 ----------
  function applyFlags() {
    if (!IS_YOUTUBE) return;
    for (const [key, attr] of Object.entries(FLAG_ATTRS)) {
      root.toggleAttribute(attr, !!state.settings[key]);
    }
  }

  function limitExceeded() {
    const L = Number(state.settings.dailyLimitMin) || 0;
    return L > 0 && state.todaySeconds >= L * 60 && Date.now() > state.snoozeUntil;
  }

  function evaluateFocus(role) {
    hidePanel();
    if (!role.focusTarget) { hideGate(); hidePill(); return; }

    if (IS_YOUTUBE) {
      // YouTube はサイト単位ではなく、動画1本ずつ判定する
      const page = ytPage();
      if (page.type === 'watch' && page.id && !state.allowed[page.id]) {
        showGate('watch:' + page.id, () => buildWatchGate(page.id));
      } else if (page.type === 'shorts') {
        showGate('shorts', buildShortsGate);
      } else if (page.type === 'home') {
        showGate('home', buildHomeGate, false);
      } else {
        hideGate();
      }
    } else if (!state.allowedHosts[HOST]) {
      showGate('site:' + HOST, buildSiteGate);
    } else {
      hideGate();
    }
    showPill();
  }

  function evaluateNormal(role) {
    hidePill();
    if (role.distraction && limitExceeded()) showGate('limit', buildLimitGate);
    else hideGate();

    if (IS_YOUTUBE && !gate && state.settings.hideHome && ytPage().type === 'home') showPanel();
    else hidePanel();
  }

  function evaluate() {
    if (!state.loaded || !HOST) return;
    applyFlags();
    if (!document.body) return; // UIは body ができてから
    const role = siteRole();
    if (isFocus()) evaluateFocus(role);
    else evaluateNormal(role);
  }

  // ---------- 定期処理 ----------
  function tick() {
    if (!extAlive()) return shutdown();
    if (gate || pill) {
      const left = FG.fmtClock(remainingMs());
      for (const s of [gate?.shadow, pill?.shadow]) {
        s?.querySelectorAll('.js-remain').forEach((el) => { el.textContent = left; });
      }
    }
    const t = gate?.shadow.querySelector('.js-title');
    if (t) { const vt = videoTitle(); if (vt && t.textContent !== vt) t.textContent = vt; }

    if (state.session && !isFocus()) evaluate(); // 時間切れ
    if (gate?.pauses) pauseMedia();

    // YouTube の自動再生を1ページにつき1回だけオフにする
    if (IS_YOUTUBE && state.settings.stopAutoplay && autoplayHandledFor !== location.href) {
      const btn = document.querySelector('.ytp-autonav-toggle-button[aria-checked="true"]');
      if (btn) { btn.click(); autoplayHandledFor = location.href; }
    }
  }

  // ページを読み込み直さずに画面が変わるサイト（SPA）向けに、URLの変化を見張る
  function watchUrl() {
    if (location.href !== lastHref) {
      lastHref = location.href;
      evaluate();
    }
  }

  function trackTime() {
    if (!siteRole().distraction) return;
    const playing = [...document.querySelectorAll('video, audio')].some((v) => !v.paused);
    if (document.visibilityState === 'visible' && (document.hasFocus() || playing)) {
      send({ type: 'watch', host: HOST, seconds: 5 });
    }
  }

  // 関所を表示している間は、ページ側のショートカットキー（スペースで再生など）を止める。
  // 文字入力やボタン操作は既定動作なのでそのまま使える。
  for (const type of ['keydown', 'keyup', 'keypress']) {
    window.addEventListener(type, (e) => {
      const inOurUi = e.composedPath().some((n) => n === gate?.host || n === panel?.host);
      if (gate || inOurUi) e.stopImmediatePropagation();
    }, true);
  }

  // ---------- 起動 ----------
  function readDay(stats) {
    const day = (stats || {})[FG.todayKey()] || {};
    state.todaySeconds = FG.daySeconds(day);
    state.returnedToday = day.returned || 0;
  }

  async function load() {
    const d = await chrome.storage.local.get(['settings', 'session', 'allowed', 'allowedHosts', 'snoozeUntil', 'stats']);
    state.settings = { ...FG.DEFAULT_SETTINGS, ...(d.settings || {}) };
    state.session = d.session || null;
    state.allowed = d.allowed || {};
    state.allowedHosts = d.allowedHosts || {};
    state.snoozeUntil = d.snoozeUntil || 0;
    readDay(d.stats);
    state.loaded = true;
  }

  if (!HOST) return;

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !extAlive()) return;
    if (ch.settings) state.settings = { ...FG.DEFAULT_SETTINGS, ...(ch.settings.newValue || {}) };
    if (ch.session) state.session = ch.session.newValue || null;
    if (ch.allowed) state.allowed = ch.allowed.newValue || {};
    if (ch.allowedHosts) state.allowedHosts = ch.allowedHosts.newValue || {};
    if (ch.snoozeUntil) state.snoozeUntil = ch.snoozeUntil.newValue || 0;
    if (ch.stats) {
      readDay(ch.stats.newValue);
      const today = panel?.shadow.querySelector('.js-today');
      if (today) today.textContent = todayText();
    }
    evaluate();
  });

  load().then(() => {
    applyFlags();
    const start = () => {
      lastHref = location.href;
      evaluate();
      timers.push(setInterval(watchUrl, 400));
      timers.push(setInterval(tick, 1000));
      timers.push(setInterval(trackTime, 5000));
    };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
  });
  if (IS_YOUTUBE) window.addEventListener('yt-navigate-finish', () => evaluate());
  window.addEventListener('popstate', () => evaluate());

  // ---------- 見た目（Shadow DOM 内なので、ページ側のCSSと干渉しない） ----------
  const UI_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .backdrop, .panel, .pill {
      font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic UI", system-ui, sans-serif;
      color: #1F1E1C; -webkit-font-smoothing: antialiased; text-align: left; line-height: normal; letter-spacing: normal;
    }
    .backdrop {
      position: fixed; inset: 0; z-index: 2147483646;
      display: grid; place-items: center; padding: 24px;
      background: rgba(24, 23, 20, .86);
      backdrop-filter: blur(14px) saturate(.6);
      animation: fade .18s ease-out;
    }
    @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
    .card {
      width: min(520px, 100%); background: #FBFAF7; border-radius: 20px;
      padding: 32px 32px 26px; box-shadow: 0 24px 80px rgba(0,0,0,.35);
      max-height: calc(100vh - 48px); overflow: auto;
    }
    .eyebrow { font-size: 13px; color: #2F5D4A; font-weight: 600; letter-spacing: .02em; margin-bottom: 20px; font-variant-numeric: tabular-nums; }
    .label { display: block; font-size: 12px; color: #77736B; margin-bottom: 6px; }
    .task { font-size: 24px; font-weight: 700; line-height: 1.4; margin-bottom: 22px; word-break: break-word; }
    .big { font-size: 22px; font-weight: 700; line-height: 1.4; margin-bottom: 8px; }
    .q { font-size: 16px; font-weight: 600; line-height: 1.6; margin-bottom: 10px; }
    .sub { font-size: 14px; color: #5D5A53; line-height: 1.7; margin: 0 0 20px; }
    .video {
      font-size: 13px; color: #5D5A53; background: #F0EEE8; border-radius: 10px;
      padding: 10px 12px; margin-bottom: 22px; line-height: 1.5; word-break: break-word;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
    }
    .video b { color: #1F1E1C; }
    .video:empty { display: none; }
    .actions { display: flex; flex-direction: column; gap: 10px; }
    .btn {
      font: inherit; font-size: 15px; font-weight: 600; border-radius: 12px; border: 0;
      padding: 14px 18px; cursor: pointer; transition: background .15s, opacity .15s; width: 100%;
    }
    .btn:focus-visible { outline: 3px solid #9CC3AE; outline-offset: 2px; }
    .primary { background: #2F5D4A; color: #fff; }
    .primary:hover { background: #264D3D; }
    .secondary { background: #1F1E1C; color: #fff; }
    .secondary:disabled { background: #D9D6CE; color: #77736B; cursor: not-allowed; }
    .ghost { background: transparent; color: #77736B; font-weight: 500; font-size: 13px; padding: 10px; }
    .ghost:hover { color: #1F1E1C; }
    .ghost.small { font-size: 12px; margin-top: 6px; text-decoration: underline; }
    .justify { margin-top: 18px; padding-top: 18px; border-top: 1px solid #E6E3DC; display: grid; gap: 10px; }
    .justify[hidden] { display: none; }
    textarea, input[type=search] {
      font: inherit; font-size: 15px; width: 100%; border: 1.5px solid #D9D6CE; border-radius: 12px;
      padding: 12px 14px; background: #fff; color: #1F1E1C; resize: none; outline: none; margin: 0;
    }
    textarea:focus, input[type=search]:focus { border-color: #2F5D4A; }
    .search { display: flex; gap: 8px; margin-bottom: 14px; }
    .search .btn { flex: none; width: auto; padding: 12px 18px; }
    .foot { margin-top: 18px; font-size: 12px; color: #2F5D4A; text-align: center; }
    .panel {
      position: fixed; top: 140px; left: 50%; transform: translateX(-50%); z-index: 100;
      width: min(560px, calc(100% - 32px)); background: #FBFAF7; border-radius: 20px;
      padding: 32px; box-shadow: 0 8px 40px rgba(0,0,0,.12); border: 1px solid #E6E3DC;
    }
    .pill {
      position: fixed; left: 16px; bottom: 16px; z-index: 2147483645;
      display: flex; align-items: center; gap: 10px; max-width: min(420px, calc(100% - 32px));
      background: #1F1E1C; color: #fff; border-radius: 999px; padding: 10px 16px;
      font-size: 13px; box-shadow: 0 6px 24px rgba(0,0,0,.3); font-variant-numeric: tabular-nums;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #7FD1A6; flex: none; }
    .pill-task { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .pill-time { flex: none; color: #BDB9AF; }
  `;
})();
