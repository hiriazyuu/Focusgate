// popup / options / content script / service worker で共通に使う定数と小道具
globalThis.FG = {
  DEFAULT_SETTINGS: {
    // 集中タイムの対象： 'list' = 誘惑サイトだけ / 'all' = 許可サイト以外のすべて
    scope: 'list',
    // 誘惑サイト：視聴時間の記録・1日の上限・集中タイム（listモード）の対象
    sites: [
      'youtube.com', 'x.com', 'twitter.com', 'instagram.com', 'tiktok.com',
      'facebook.com', 'threads.com', 'reddit.com', 'nicovideo.jp', 'twitch.tv',
      'netflix.com', 'abema.tv'
    ],
    // 許可サイト：allモードでも関所を出さないサイト
    allowSites: [
      'google.com', 'github.com', 'stackoverflow.com', 'developer.mozilla.org',
      'qiita.com', 'zenn.dev', 'notion.so', 'claude.ai', 'localhost', '127.0.0.1'
    ],
    // YouTube 専用
    hideHome: true,       // ホームのおすすめを隠す
    hideRelated: true,    // 再生ページの関連動画を隠す
    hideShorts: true,     // ショートを隠す
    hideEndscreen: true,  // 終了画面のおすすめを隠す
    hideComments: false,  // コメント欄を隠す
    stopAutoplay: true,   // 自動再生をオフにする
    dailyLimitMin: 0      // 誘惑サイト合計の1日の上限（分）。0 = 無制限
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
  },

  // "https://www.youtube.com/watch?v=1" や "m.x.com" → "youtube.com" / "x.com"
  normHost(input) {
    let s = String(input || '').trim().toLowerCase();
    if (!s) return '';
    try {
      s = new URL(s.includes('://') ? s : 'https://' + s).hostname;
    } catch {
      return '';
    }
    s = s.replace(/^(www|m|mobile)\./, '').replace(/\.$/, '');
    const ok = s === 'localhost' || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s);
    return ok ? s : '';
  },

  // host が list のどれか（またはそのサブドメイン）に当たるか
  matchHost(host, list) {
    if (!host || !Array.isArray(list)) return null;
    return list.find((d) => host === d || host.endsWith('.' + d)) || null;
  },

  // その日の誘惑サイト合計秒数（v1.0 の ytSeconds も合算）
  daySeconds(day) {
    if (!day) return 0;
    const sites = Object.values(day.sites || {}).reduce((a, b) => a + b, 0);
    return sites + (day.ytSeconds || 0);
  },

  // その日のサイト別秒数（多い順）
  daySites(day) {
    const m = { ...(day?.sites || {}) };
    if (day?.ytSeconds) m['youtube.com'] = (m['youtube.com'] || 0) + day.ytSeconds;
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  }
};
