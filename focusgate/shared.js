// popup / content script / service worker で共通に使う定数と小道具
globalThis.FG = {
  DEFAULT_SETTINGS: {
    hideHome: true,       // ホームのおすすめを隠す
    hideRelated: true,    // 再生ページの関連動画を隠す
    hideShorts: true,     // ショートを隠す
    hideEndscreen: true,  // 終了画面のおすすめを隠す
    hideComments: false,  // コメント欄を隠す
    stopAutoplay: true,   // 自動再生をオフにする
    dailyLimitMin: 0      // 1日の上限（分）。0 = 無制限
  },

  todayKey(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  },

  // 残りミリ秒 → "12:34"
  fmtClock(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  },

  isActive(session, now = Date.now()) {
    return !!(session && session.endAt > now);
  }
};
