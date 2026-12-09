# FocusGate Lite（iPhone Safari版）

iPhone の Safari で YouTube や SNS を開いたときに、一度だけ立ち止まらせるスクリプトです。
無料の Safari 拡張機能 **Userscripts** の上で動くので、**Mac も Xcode も不要** です。

<p>
  <img src="../docs/images/ios-entry.png" width="24%" alt="ちょっと待って">
  <img src="../docs/images/ios-watch.png" width="24%" alt="この動画は必要？">
  <img src="../docs/images/ios-pill.png" width="24%" alt="残り時間">
  <img src="../docs/images/ios-limit.png" width="24%" alt="1日の上限">
</p>

## できること

- **ちょっと待って**：誘惑サイトを開くと、まず「やめておく」を出す
- **その場で集中タイム**：やることと時間を書いて、そのまま集中タイムを始められる
- **それでも見るなら**：理由を書いて5秒待つと、15分だけ見られる。時間が来たら「そろそろ戻りませんか？」
- **集中タイム中**：YouTube は動画1本ずつ確認、ショートは見られない。ほかのサイトは理由を書くと集中タイム中は開ける
- **残り時間**：画面下に表示。タップすると「途中でやめる」（2回押し）
- **1日の上限**：誘惑サイトの合計が上限を超えたら「今日はここまでにする / あと5分だけ」

## インストール

1. App Store で **Userscripts**（開発元：Justin Wasack、無料）を入れて、一度アプリを開く
2. iPhone の **設定 → アプリ → Safari → 機能拡張 → Userscripts** をオンにする
   - 「その他のWebサイト」を **許可** にしておく（どのサイトでも動かすため）
3. Safari でこのURLを開く
   https://raw.githubusercontent.com/hiriazyuu/Focusgate/main/ios/focusgate.user.js
4. アドレスバーの左のアイコン（ぁあ / パズルのマーク）→ **Userscripts** をタップし、出てきた画面でインストールする

> うまく出ないときは、`focusgate.user.js` をファイルアプリの「Userscripts」フォルダに保存しても入れられます。

## 設定を変えるには

Userscripts アプリでスクリプトを開き、先頭の `CONFIG` を書き換えます。

| 項目 | 意味 | 初期値 |
|---|---|---|
| `sites` | 誘惑サイト | YouTube、X、Instagram など12サイト |
| `scope` | `'list'` = 誘惑サイトだけ / `'all'` = 許可サイト以外すべて | `'list'` |
| `allowSites` | `'all'` のときも開ける許可サイト | Google、GitHub など |
| `askEvenWithoutFocus` | 集中タイム外でも「ちょっと待って」を出すか | `true` |
| `breakMinutes` | 「それでも見る」で見られる分数 | `15` |
| `durations` | 集中タイムの長さの選択肢 | `[15, 25, 50, 90]` |
| `dailyLimitMin` | 1日の上限（分）。0 で無制限 | `60` |

## PC版との違い

| | PC版（Chrome拡張） | iPhone版（Lite） |
|---|---|---|
| 動く場所 | Chrome / Edge など | iPhone の Safari（Userscripts 経由） |
| 集中タイムの開始 | ツールバーのポップアップ | 誘惑サイトを開いたときの確認画面 |
| 設定 | 設定ページ | スクリプト先頭の `CONFIG` |
| 記録 | ポップアップで7日間のグラフ・理由のメモ | 今日の時間と引き返した回数を確認画面に表示 |
| 「閉じて戻る」 | タブを閉じる | 前のページに戻る（スクリプトからはタブを閉じられないため） |

PC版とiPhone版のデータは同期しません。また、YouTube **アプリ** や X **アプリ** は止められません（Safari で開いたときだけ動きます）。アプリで見るクセがある場合は、アプリを消して Safari で見るようにすると効果が出やすいです。

## しくみ

- データは Userscripts の `GM.getValue` / `GM.setValue` で iPhone の中にだけ保存します
- 画面は Shadow DOM の中に描くので、サイトのデザインと干渉しません
- iPhone では16px未満の入力欄にフォーカスすると画面が勝手に拡大されるため、入力欄は16pxにしています
- `tests/e2e_ios.py` で、iPhoneの画面サイズの Chrome に GM API を模擬して25項目を自動テストしています
