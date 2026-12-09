"""FocusGate Lite（iPhone Safari版 / ios/focusgate.user.js）のテスト

Userscripts アプリの GM.getValue / GM.setValue を模擬して、iPhone の画面サイズの Chrome で動かします。
本物のサイトには接続しません。

実行: python tests/e2e_ios.py   （Google Chrome を使う場合は CHROME_PATH を指定）
"""
import asyncio, json, os
from pathlib import Path
from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
SCRIPT = (HERE.parent / "ios" / "focusgate.user.js").read_text(encoding="utf-8")
OUT = HERE / "screenshots"
OUT.mkdir(exist_ok=True)
CHROME = os.environ.get("CHROME_PATH")

def page_html(title, color, body=""):
    return f"""<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title></head>
<body style="margin:0;font-family:sans-serif"><div style="height:56px;background:{color}"></div>
<div style="padding:20px;font-size:22px">{title}</div>{body}
<div style="padding:0 20px">{'<p>タイムラインの投稿がずっと続く…</p>' * 30}</div></body></html>"""

YT_HOME = page_html("YouTube", "#eee", "<ytm-browse><ytm-rich-grid-renderer><div style='height:200px;background:tomato'>FEED</div></ytm-rich-grid-renderer></ytm-browse>")
YT_WATCH = page_html("猫が100匹いる動画 - YouTube", "#eee",
    "<video width='390' height='220' style='background:#000'></video>"
    "<ytm-item-section-renderer section-identifier='related-items'>RELATED</ytm-item-section-renderer>")

async def handler(route):
    url = route.request.url
    host = url.split("://", 1)[1].split("/", 1)[0]
    path = "/" + url.split("://", 1)[1].split("/", 1)[1] if "/" in url.split("://", 1)[1] else "/"
    if "youtube.com" in host:
        body = YT_WATCH if path.startswith("/watch") or path.startswith("/shorts") else YT_HOME
    else:
        body = page_html({"x.com": "ホーム / X", "github.com": "GitHub"}.get(host, host), "#333")
    await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

results = []
def check(name, ok):
    results.append((name, bool(ok)))
    print(("  ✓ " if ok else "  ✗ ") + name)

async def gate_text(page):
    return await page.evaluate("(() => { const h = document.getElementById('fg-gate'); return h ? h.shadowRoot.textContent : ''; })()")

async def has(page, id_):
    return await page.evaluate(f"!!document.getElementById('{id_}')")

async def main():
    store = {}  # GM の保存先（全サイトで共有）
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME, headless=True)
        ctx = await browser.new_context(
            viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True, locale="ja-JP",
            user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")
        await ctx.expose_function("__gmGet", lambda k: store.get(k))
        await ctx.expose_function("__gmSet", lambda k, v: store.__setitem__(k, v))
        await ctx.add_init_script("""window.GM = {
            getValue: (k) => window.__gmGet(k).then((v) => (v === null ? undefined : v)),
            setValue: (k, v) => window.__gmSet(k, v) };""")
        await ctx.add_init_script(SCRIPT)
        for h in ["m.youtube.com", "x.com", "github.com"]:
            await ctx.route(f"https://{h}/**", handler)
        g = lambda k, d=None: json.loads(store[k]) if store.get(k) else d
        today = lambda: (lambda s: s[sorted(s)[-1]] if s else {})(g("stats", {}))
        tap = lambda page, sel: page.locator(f"#fg-gate {sel}").first.tap()

        print("[集中タイム外]")
        x = await ctx.new_page()
        await x.goto("https://x.com/home"); await asyncio.sleep(1.2)
        check("誘惑サイトを開くと「ちょっと待って」が出る", "ちょっと待って" in await gate_text(x))
        fs = await x.evaluate("getComputedStyle(document.getElementById('fg-gate').shadowRoot.querySelector('textarea')).fontSize")
        check("入力欄が16px（iPhoneで画面が勝手に拡大しない）", fs == "16px")
        await x.screenshot(path=str(OUT / "ios_entry.png"))
        await tap(x, ".actions .primary"); await asyncio.sleep(0.4)
        check("「やめておく」で、ほめる画面が出る", "ナイス判断" in await gate_text(x))
        await asyncio.sleep(1.6)
        check("そのあとページを離れる", x.url == "about:blank")
        check("引き返した回数が記録される", today().get("returned") == 1)

        gh = await ctx.new_page()
        await gh.goto("https://github.com/"); await asyncio.sleep(1)
        check("誘惑サイト以外では何も出ない", not await has(gh, "fg-gate"))

        print("[確認画面から集中タイムを始める]")
        await x.goto("https://x.com/home"); await asyncio.sleep(1.2)
        await x.locator("#fg-gate .section textarea").first.fill("企画書の第2章を書き上げる")
        await x.locator("#fg-gate .chip", has_text="50分").tap()
        await x.locator("#fg-gate .section .secondary").first.tap(); await asyncio.sleep(0.6)
        s = g("session")
        check("集中タイムが50分で始まる", s and s["minutes"] == 50 and s["task"] == "企画書の第2章を書き上げる")
        await asyncio.sleep(1.6)

        print("[集中タイム中]")
        yt = await ctx.new_page()
        await yt.goto("https://m.youtube.com/watch?v=abc123"); await asyncio.sleep(1.2)
        t = await gate_text(yt)
        check("YouTube動画で「この動画は必要？」が出る", "この動画は、これに必要ですか" in t and "企画書の第2章" in t)
        check("画面下に残り時間が出る", await has(yt, "fg-pill"))
        check("関連動画が隠れる", await yt.evaluate("getComputedStyle(document.querySelector('ytm-item-section-renderer')).display") == "none")
        await yt.screenshot(path=str(OUT / "ios_watch.png"))
        await tap(yt, ".actions .ghost")
        await yt.locator("#fg-gate textarea").fill("グラフの作り方を確認する")
        await asyncio.sleep(5.4)
        await tap(yt, ".justify .secondary"); await asyncio.sleep(0.8)
        check("理由を書いて5秒待つと、その動画を見られる", not await has(yt, "fg-gate"))
        await yt.screenshot(path=str(OUT / "ios_pill.png"))
        await yt.goto("https://m.youtube.com/watch?v=zzz999"); await asyncio.sleep(1.2)
        check("別の動画では、また確認が出る", await has(yt, "fg-gate"))
        await yt.goto("https://m.youtube.com/shorts/xyz"); await asyncio.sleep(1.2)
        check("ショートは見られない", "ショートは集中タイム中は見られません" in await gate_text(yt))

        await x.goto("https://x.com/explore"); await asyncio.sleep(1.2)
        check("Xでは「このサイトは必要？」が出る", "このサイトは、これに必要ですか" in await gate_text(x))
        await tap(x, ".actions .ghost")
        await x.locator("#fg-gate textarea").fill("資料に載せる事例を1つ探す")
        await asyncio.sleep(5.4)
        await tap(x, ".justify .secondary"); await asyncio.sleep(0.8)
        check("理由を書くと、集中タイム中はXを開ける", not await has(x, "fg-gate"))
        await x.reload(); await asyncio.sleep(1.2)
        check("読み込み直しても開けたまま", not await has(x, "fg-gate"))

        await x.locator("#fg-pill .pill").tap(); await asyncio.sleep(0.2)
        stop = x.locator("#fg-pill .pill-stop")
        check("残り時間の表示をタップすると「途中でやめる」が出る", await stop.is_visible())
        await stop.tap(); await asyncio.sleep(0.2)
        check("1回目では終わらない", g("session") is not None)
        await stop.tap(); await asyncio.sleep(0.8)
        check("2回押すと集中タイムが終わる", g("session") is None and today().get("gaveUp") == 1)

        print("[休憩・上限]")
        await asyncio.sleep(0.5)
        check("終わると、Xでまた「ちょっと待って」が出る", "ちょっと待って" in await gate_text(x))
        await tap(x, ".section .ghost")
        await x.locator("#fg-gate .justify textarea").fill("休憩として少しだけ見る")
        await asyncio.sleep(5.4)
        await tap(x, ".justify .secondary"); await asyncio.sleep(0.8)
        check("「15分だけ見る」で開ける", not await has(x, "fg-gate"))
        check("休憩中の残り時間が出る", "休憩中" in await x.evaluate("document.getElementById('fg-pill').shadowRoot.textContent"))
        passes = g("passes"); passes["x.com"]["until"] = int(__import__("time").time() * 1000) - 1000
        store["passes"] = json.dumps(passes)
        await asyncio.sleep(3.5)
        check("休憩が終わると「そろそろ戻りませんか？」が出る", "そろそろ戻りませんか" in await gate_text(x))

        stats = g("stats"); day = sorted(stats)[-1]
        stats[day]["sites"] = {"x.com": 2400, "youtube.com": 1300}
        store["stats"] = json.dumps(stats)
        await x.reload(); await asyncio.sleep(1.2)
        check("1日の上限を超えると「今日の上限に届きました」が出る", "今日の上限に届きました" in await gate_text(x))
        await x.screenshot(path=str(OUT / "ios_limit.png"))
        await tap(x, ".actions .ghost"); await asyncio.sleep(0.6)
        check("「あと5分だけ」で閉じられる", "今日の上限" not in await gate_text(x))

        await browser.close()

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    if failed:
        raise SystemExit("失敗: " + ", ".join(failed))

asyncio.run(main())
