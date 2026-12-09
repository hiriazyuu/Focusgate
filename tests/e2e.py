"""FocusGate のE2Eテスト

YouTube や SNS を模したページを用意し、拡張機能を読み込んだChromeで動作を確認します。
本物のサイトには接続しません（Playwright の route でページを差し替えています）。

実行:
  pip install playwright && playwright install chromium
  python tests/e2e.py
  （Google Chrome を使う場合は CHROME_PATH=/path/to/chrome を指定）
"""
import asyncio, os, tempfile
from pathlib import Path
from playwright.async_api import async_playwright

EXT = str(Path(__file__).resolve().parents[1])
OUT = Path(__file__).resolve().parent / "screenshots"
OUT.mkdir(exist_ok=True)
CHROME = os.environ.get("CHROME_PATH")  # 未指定なら Playwright の Chromium

# ---------- 疑似ページ ----------
YT_HOME = """<html><head><title>YouTube</title></head><body style="margin:0;font-family:sans-serif">
<div style="height:56px;background:#eee">masthead</div>
<ytd-browse page-subtype="home"><div id="chips-wrapper">CHIPS</div>
<ytd-rich-grid-renderer><div style="height:300px;background:tomato">RECOMMENDED FEED</div></ytd-rich-grid-renderer>
<ytd-rich-section-renderer><ytd-rich-shelf-renderer is-shorts>SHORTS SHELF</ytd-rich-shelf-renderer></ytd-rich-section-renderer>
</ytd-browse></body></html>"""
YT_WATCH = """<html><head><title>猫が100匹いる動画 - YouTube</title></head><body style="margin:0;font-family:sans-serif">
<ytd-watch-flexy><div id="primary"><video width="640" height="360" style="background:#000"></video>
<ytd-watch-metadata><h1>猫が100匹いる動画</h1></ytd-watch-metadata>
<button class="ytp-autonav-toggle-button" aria-checked="true" onclick="this.setAttribute('aria-checked','false')">autoplay</button>
<ytd-comments id="comments">COMMENTS</ytd-comments></div>
<div id="secondary"><div id="related">RELATED VIDEOS</div></div></ytd-watch-flexy></body></html>"""

def site_page(title, color):
    return f"""<html><head><title>{title}</title><style>body{{margin:0;font-family:sans-serif}}</style></head>
<body><div style="height:64px;background:{color}"></div>
<div style="padding:40px;font-size:28px">{title}</div>
<div style="padding:0 40px">{'<p>タイムラインの投稿がずっと続く…</p>' * 30}</div></body></html>"""

PAGES = {
    "x.com": site_page("ホーム / X", "#111"),
    "github.com": site_page("GitHub", "#24292f"),
    "example.org": site_page("まとめサイト", "#c0392b"),
    "strict-csp.example": site_page("CSPが厳しいサイト", "#555"),
}

async def handler(route):
    url = route.request.url
    host = url.split("://", 1)[1].split("/", 1)[0].replace("www.", "")
    path = "/" + url.split("://", 1)[1].split("/", 1)[1] if "/" in url.split("://", 1)[1] else "/"
    headers = {}
    if host == "youtube.com":
        body = YT_WATCH if path.startswith("/watch") else YT_HOME
    else:
        body = PAGES.get(host, site_page(host, "#888"))
        if host == "strict-csp.example":
            # <style> もインラインスタイルも禁止する厳しいCSP
            headers["Content-Security-Policy"] = "default-src 'self'; style-src 'none'"
    await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body, headers=headers)

# ---------- 結果の記録 ----------
results = []
def check(name, ok):
    results.append((name, bool(ok)))
    print(("  ✓ " if ok else "  ✗ ") + name)

async def visible(page, sel):
    return await page.evaluate(f"(()=>{{const e=document.querySelector('{sel}');return e?getComputedStyle(e).display!=='none':null}})()")

async def has(page, id_):
    return await page.evaluate(f"!!document.getElementById('{id_}')")

async def open_page(ctx, url, wait=1.5):
    p = await ctx.new_page()
    await p.goto(url)
    await asyncio.sleep(wait)
    return p

async def justify(page, reason):
    gate = page.locator("#fg-gate")
    await gate.locator(".actions .ghost").click()
    await gate.locator("textarea").fill(reason)
    await asyncio.sleep(5.4)
    await gate.locator(".justify button").click()
    await asyncio.sleep(0.8)

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            tempfile.mkdtemp(), executable_path=CHROME, headless=True,
            args=["--headless=new", f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
                  "--disable-features=DisableLoadExtensionCommandLineSwitch", "--lang=ja"],
            viewport={"width": 1280, "height": 800}, locale="ja-JP", device_scale_factor=2)
        for h in ["youtube.com", "x.com", "github.com", "example.org", "strict-csp.example"]:
            await ctx.route(f"https://{h}/**", handler)
            await ctx.route(f"https://www.{h}/**", handler)
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker", timeout=10000)
        ext_id = sw.url.split("/")[2]
        await asyncio.sleep(1)
        storage = lambda: sw.evaluate("chrome.storage.local.get(null)")
        async def set_settings(patch):
            await sw.evaluate("""async (patch) => { const {settings} = await chrome.storage.local.get('settings');
                await chrome.storage.local.set({settings: {...settings, ...patch}}); }""", patch)
            await asyncio.sleep(0.5)

        print("[ふだん]")
        page = await open_page(ctx, "https://www.youtube.com/")
        check("YouTubeホームのおすすめが隠れる", await visible(page, "ytd-rich-grid-renderer") is False)
        check("YouTubeのショート棚が隠れる", await visible(page, "ytd-rich-shelf-renderer") is False)
        check("YouTubeホームに検索パネルが出る", await has(page, "fg-panel"))
        await page.goto("https://www.youtube.com/watch?v=abc123"); await asyncio.sleep(2.5)
        check("関連動画が隠れる", await visible(page, "#related") is False)
        check("自動再生がオフになる", await page.get_attribute(".ytp-autonav-toggle-button", "aria-checked") == "false")
        x = await open_page(ctx, "https://x.com/home")
        check("集中前は x.com に関所が出ない", not await has(x, "fg-gate"))

        print("[集中タイム（誘惑サイトだけ）]")
        pop = await ctx.new_page()
        await pop.set_viewport_size({"width": 340, "height": 760})
        await pop.goto(f"chrome-extension://{ext_id}/popup.html")
        await pop.fill("#task", "企画書の第2章を書き上げる")
        await pop.click("button[data-min='50']")
        await pop.click("#start")
        await asyncio.sleep(1)
        await pop.screenshot(path=str(OUT / "popup_active.png"))

        await page.bring_to_front(); await page.reload(); await asyncio.sleep(2)
        check("YouTube動画で関所が出る", await has(page, "fg-gate"))
        await page.screenshot(path=str(OUT / "gate_youtube.png"))
        await page.evaluate("window.__keys=0; document.addEventListener('keydown',()=>window.__keys++)")
        await page.locator("#fg-gate .actions .ghost").click()
        await page.locator("#fg-gate textarea").press("Space")
        check("関所の入力中にキーがページへ漏れない", await page.evaluate("window.__keys") == 0)
        btn = page.locator("#fg-gate .justify button")
        check("理由を書いても5秒たつまで押せない", await btn.is_disabled())
        await page.locator("#fg-gate textarea").fill("グラフの作り方を確認する")
        await asyncio.sleep(5.4)
        await btn.click(); await asyncio.sleep(0.8)
        check("理由を書いて5秒待つと動画を見られる", not await has(page, "fg-gate"))
        await page.goto("https://www.youtube.com/watch?v=zzz999"); await asyncio.sleep(1.5)
        check("別の動画では、また関所が出る", await has(page, "fg-gate"))

        await x.bring_to_front(); await x.reload(); await asyncio.sleep(1.5)
        check("x.com で関所が出る", await has(x, "fg-gate"))
        await x.screenshot(path=str(OUT / "gate_site.png"))
        await justify(x, "資料に載せる事例を1つ探す")
        check("理由を書くと x.com を開ける", not await has(x, "fg-gate"))
        check("開いたサイトに残り時間の表示が出る", await has(x, "fg-pill"))
        await x.reload(); await asyncio.sleep(1.5)
        check("許可したサイトは集中中ずっと開ける", not await has(x, "fg-gate"))
        await x.screenshot(path=str(OUT / "site_allowed_pill.png"))

        gh = await open_page(ctx, "https://github.com/")
        check("誘惑サイト以外（github.com）には関所が出ない", not await has(gh, "fg-gate"))
        ex = await open_page(ctx, "https://example.org/")
        check("誘惑サイト以外（example.org）には関所が出ない", not await has(ex, "fg-gate"))

        print("[集中タイム（許可サイト以外すべて）]")
        await set_settings({"scope": "all"})
        await ex.bring_to_front(); await ex.reload(); await asyncio.sleep(1.5)
        check("全サイトモードでは example.org にも関所が出る", await has(ex, "fg-gate"))
        await gh.reload(); await asyncio.sleep(1.5)
        check("許可サイト（github.com）には関所が出ない", not await has(gh, "fg-gate"))
        always = ex.locator("#fg-gate .ghost.small")
        await always.click(); await asyncio.sleep(0.3)
        check("「いつも許可」は1回目では追加されない", await has(ex, "fg-gate"))
        await always.click(); await asyncio.sleep(1)
        st = await storage()
        check("「いつも許可」を2回押すと許可サイトに追加される", "example.org" in st["settings"]["allowSites"])
        check("許可サイトに追加すると関所が消える", not await has(ex, "fg-gate"))

        csp = await open_page(ctx, "https://strict-csp.example/")
        bg = await csp.evaluate("""(() => { const h = document.getElementById('fg-gate'); if (!h) return null;
            const c = h.shadowRoot.querySelector('.card'); return getComputedStyle(c).backgroundColor; })()""")
        check("CSPが厳しいサイトでも関所が正しい見た目で出る", bg == "rgb(251, 250, 247)")
        n = len(ctx.pages)
        await csp.locator("#fg-gate .primary").click(); await asyncio.sleep(1)
        check("「閉じて作業に戻る」でタブが閉じる", len(ctx.pages) == n - 1)

        print("[記録と上限]")
        await x.bring_to_front(); await asyncio.sleep(6)
        st = await storage()
        day = next(iter(sorted(st["stats"].items())))[1] if st.get("stats") else {}
        today = st["stats"][sorted(st["stats"])[-1]]
        check("誘惑サイトの時間がサイト別に記録される", today.get("sites", {}).get("x.com", 0) > 0)

        await pop.bring_to_front()
        await pop.click("#stop"); await pop.click("#stop"); await asyncio.sleep(0.8)
        await set_settings({"scope": "list", "dailyLimitMin": 60})
        await sw.evaluate("""async () => { const k = FG.todayKey(); const {stats={}} = await chrome.storage.local.get('stats');
            stats[k] = {...(stats[k]||{}), sites: {'youtube.com': 2400, 'x.com': 1300}};
            await chrome.storage.local.set({stats}); }""")
        await asyncio.sleep(0.8)
        await pop.reload(); await asyncio.sleep(0.8)
        check("ポップアップにサイト別の内訳が出る", "youtube.com" in (await pop.text_content("#breakdown")))
        await pop.screenshot(path=str(OUT / "popup_stats.png"), full_page=True)
        x2 = await open_page(ctx, "https://x.com/explore")
        check("上限を超えると誘惑サイトで確認が出る", await has(x2, "fg-gate"))
        await x2.screenshot(path=str(OUT / "limit.png"))
        gh2 = await open_page(ctx, "https://github.com/")
        check("上限を超えても誘惑サイト以外には出ない", not await has(gh2, "fg-gate"))
        await x2.bring_to_front()
        await x2.locator("#fg-gate .ghost").click(); await asyncio.sleep(0.6)
        check("「あと5分だけ」で閉じられる", not await has(x2, "fg-gate"))

        print("[設定ページ]")
        opt = await ctx.new_page()
        await opt.goto(f"chrome-extension://{ext_id}/options.html"); await asyncio.sleep(0.5)
        await opt.fill("form[data-list=sites] input", "https://www.instagram.com/explore/")
        await opt.fill("form[data-list=sites] input", "https://news.example.com/top")
        await opt.press("form[data-list=sites] input", "Enter"); await asyncio.sleep(0.5)
        st = await storage()
        check("URLを貼っても、ドメインだけが登録される", "news.example.com" in st["settings"]["sites"])
        await opt.fill("form[data-list=sites] input", "これはURLではない")
        await opt.press("form[data-list=sites] input", "Enter"); await asyncio.sleep(0.3)
        check("URLでない入力は登録されない", "error" in (await opt.get_attribute("form[data-list=sites] input", "class") or ""))
        await opt.locator("#sites .chip", has_text="news.example.com").locator("button").click(); await asyncio.sleep(0.5)
        st = await storage()
        check("×で誘惑サイトから外せる", "news.example.com" not in st["settings"]["sites"])
        await opt.set_viewport_size({"width": 900, "height": 1400})
        await opt.screenshot(path=str(OUT / "options.png"), full_page=True)

        await ctx.close()

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    if failed:
        raise SystemExit("失敗: " + ", ".join(failed))

asyncio.run(main())
