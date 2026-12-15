<p align="center">
  <img src="web/icon.svg" width="128" height="128" alt="rex-web のアイコン">
</p>

# rex-web

Mac で動く [Rex](https://superlogical.com) のセッションを、Android などのブラウザから Tailscale 越しに使う PWA。

- サイドバー: セッションとタブの一覧、プログラムの状態（working / blocked など）、セッションの作成・名前変更・並べ替え・終了、タブの作成・名前変更・終了
- ターミナル: libghostty-vt（WebAssembly）で Rex のスナップショットとライブ出力を描画し、キー入力・IME・貼り付けを送る。ペインの切り替えと分割
- スマホ向け: Esc / Tab / Ctrl / Alt / 矢印などの補助キー、スワイプでのスクロール、画面の大きさに合わせたリサイズ

## 仕組み

```
Android の Chrome（PWA）
   │  https://<mac>.<tailnet>.ts.net:7443   tailscale serve（tailnet の中だけ）
   ▼
server/server.ts（127.0.0.1:7298）
   ├─ dist/ の静的ファイル（app.js, rexvt.wasm など）
   └─ /api/control, /api/data を Rex の Unix ソケットへ中継
```

Rex は Origin が自分のアドレスでない WebSocket を拒否するので、ブラウザから直接はつなげない。中継サーバーは次のことを確かめる。

- Origin が中継サーバー自身のホストであること（ほかのサイトからの WebSocket を防ぐ）
- `tailscale serve` 経由のときは、`Tailscale-User-Login` が許可したログインであること（既定は Mac の Tailscale ユーザー。`REX_WEB_ALLOWED_LOGINS` でカンマ区切りに指定できる）
- それ以外はループバックからの接続だけを通す

## セットアップ（macOS）

必要なもの: bun、zig 0.17、Tailscale、動いている Rex。

```sh
bun install
bun run build                        # vt/ を wasm にビルドし、web/ を dist/ にまとめる
bun scripts/launchd.ts install       # サーバーを LaunchAgent で常駐させる（ログは .rex-web/server.log）
tailscale serve --bg --https=7443 http://127.0.0.1:7298
```

Android では Tailscale アプリで同じ tailnet に入り、Chrome で `https://<mac>.<tailnet>.ts.net:7443/` を開いて「ホーム画面に追加」する。

止めるとき:

```sh
bun scripts/launchd.ts uninstall
tailscale serve --https=7443 off
```

## 読みやすい表示

上部の ↩︎ ボタンで切り替える。ターミナルの大きさは変えずに、中身をこの画面の幅で折り返し直して表示する。

- libghostty-vt の formatter で画面とスクロールバックを、折り返しを解いた VT シーケンスとして取り出し、この画面の幅の別の端末に書き込んで再整形する。出力が続くあいだは 150ms ごとに作り直す
- 普通の出力やログは読みやすくなる。罫線の枠・表・画面下に固定された行など、幅を前提に描かれたものは崩れる
- この表示のあいだは、タップをマウスのクリックとして送らず、スワイプはこの表示の中だけでスクロールする

## 入力待ちの通知

サイドバー下の「入力待ちを通知する」をオンにすると、その端末に Web Push で通知が届く（オンにした直後にテスト通知が 1 件届く）。

- 通知するのは、ターミナルのプログラム（Claude Code など）が OSC 7501 で `blocked` を報告したときと、`working` から `done` に変わったとき。2 秒以内に作業に戻ったら送らない
- Mac のキーボードかマウスが直近 60 秒以内に使われていたら送らない（`REX_WEB_PUSH_MAC_IDLE_SECS` で変えられる）。アプリを画面に出しているときも表示しない
- 通知をタップすると、そのペインを開く
- 通知は Google などのプッシュサービスを経由する。本文は端末の鍵で暗号化されていて、プッシュサービスには読めない
- 署名用の鍵（VAPID）は初回に作って `.rex-web/vapid.json` に置く。`REX_WEB_VAPID_PUBLIC_KEY` と `REX_WEB_VAPID_PRIVATE_KEY` があればそちらを使う。購読は `.rex-web/push-subscriptions.json` に保存する

## 開発

```sh
bun run start        # サーバーを前面で起動
bun run build:web    # web/ だけビルドし直す
bun test             # 単体テストと、ローカルの Rex を使う結合テスト
bun run typecheck
```

- `vt/src/rexvt.c`: libghostty-vt の薄いラッパー。スナップショットの復元と、画面をセルの配列にして JS に渡す
- `web/src/rex.ts`: Rex API（control / data 接続、APC メッセージの切り出し、再接続）
- `web/src/termstream.ts`: data 接続を libghostty-vt につなぐ
- `web/src/renderer.ts`: canvas への描画
- `web/src/input.ts`: キーボード・IME・補助キー
- `web/src/store.ts`: セッション・タブ・状態の同期
- `web/src/main.ts`: 画面
- `server/notify.ts`: 入力待ちを見張って Web Push を送る

Rex の API 仕様は、Rex サーバーの `/llms.txt` にある。

## 注意

- 「この画面の大きさに合わせる」がオンのとき、開いたペインの所有者になってサイズを変える。Mac の Rex.app には枠付きで表示される。ページを閉じるかバックグラウンドにすると所有者を返す
- 「選んだタブを Mac でも表示する」がオンのとき、タブやペインを選ぶとセッションのアクティブなタブも切り替わる
- Ghostty のスナップショット形式はまだ互換性の保証がない。Rex を更新して表示が崩れたら、`vt/build.zig.zon` の ghostty を Rex が使う版に合わせて上げる
