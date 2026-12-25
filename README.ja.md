<p align="center">
  <img src="web/icon.svg" width="112" height="112" alt="">
</p>

<h1 align="center">tailrex</h1>

<p align="center">
  Mac で動いている <a href="https://superlogical.com">Rex</a> のセッションを、スマホやタブレットのブラウザから使えるようにする Web アプリです。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <a href="README.md">English</a>
</p>

https://github.com/user-attachments/assets/1813cccc-63d1-49ea-a53a-dfea562def87

Mac の Rex で開いているセッションやタブ、ペインを、スマホやタブレット（Android / iPhone / iPad）のブラウザから開いて操作できます。ターミナルの描画には Ghostty の libghostty-vt を使っているので、Claude Code や vim も Mac と同じように表示されます。専用アプリを入れる必要はなく、ホーム画面に追加すれば普通のアプリのように開けます。

Mac とスマホは Tailscale でつなぎます。サーバーは tailnet の中にだけ公開され、インターネットからは見えません。

Rex の公式なアプリではありません。画面の言語はブラウザの設定に合わせて日本語か英語になり、設定画面から手動で切り替えることもできます。

## 機能

<table>
<tr>
<td width="60%" valign="middle">

### Mac と同じ表示

ターミナルの描画に Ghostty の libghostty-vt を使っているので、Claude Code や vim も Mac の Rex と同じように表示されます。色は Mac の Rex のテーマに合わせて変わり、フォントは内蔵の等幅フォント（JetBrains Mono、Fira Code、IBM Plex Mono、Geist Mono）から選べます。

</td>
<td width="40%" align="center">
  <img src="docs/ja/terminal.png" width="240" alt="スマホで開いた Rex の Claude Code セッションと下部ドック・補助キー">
</td>
</tr>
<tr>
<td width="60%" valign="middle">

### ターミナル向けのキーと定型文

Esc、Ctrl、矢印キーは画面下のキーバーに並び、スワイプするとほかのキーも出てきます。「続けて」「コミットして」のようにエージェントへよく送る言葉は、ショートカットに登録しておけばワンタップで送れます。

</td>
<td width="40%" align="center">
  <img src="docs/ja/keys.gif" width="240" alt="キーバーをスワイプしてほかのキーを出し、ショートカットから Claude Code に「続けて」を送る">
</td>
</tr>
<tr>
<td width="60%" valign="middle">

### スマホのキーボードでそのまま入力

キーボードのボタンをタップすれば、フリック入力など、スマホのいつものキーボードで打てます。日本語の変換中の文字はターミナルのカーソル位置にその場で表示されるので、送る前に確かめられます。

</td>
<td width="40%" align="center">
  <img src="docs/ja/keyboard.gif" width="240" alt="Pixel で Gboard を出し、フリックで打った「直して」が Claude Code の入力行にその場で表示され、送信される">
</td>
</tr>
<tr>
<td width="60%" valign="middle">

### 入力待ちのペインにすぐ移動

セッション一覧はペインを状態ごとにまとめるので、許可を待っているペインが一目でわかり、ワンタップで移動できます。セッション・タブ・ペインの切り替え・作成・分割・並び替え・終了・検索もスマホからできます。

</td>
<td width="40%" align="center">
  <img src="docs/ja/sidebar.png" width="240" alt="許可待ちペインを表示しているセッション一覧">
</td>
</tr>
<tr>
<td width="60%" valign="middle">

### 写真を AI エージェントに渡す

スマホで写真やファイルを選ぶと Mac に送られ、ペインにファイルのパスが貼り付けられます。Claude Code・Codex・Antigravity などのエージェントはそこから画像を読むので、そのまま画像について指示を書けます。

</td>
<td width="40%" align="center">
  <img src="docs/ja/upload.gif" width="240" alt="添付シートで「写真・画像」を選ぶと、Claude Code に [Image #1] として入る">
</td>
</tr>
<tr>
<td width="60%" valign="middle">

### 開発サーバーをスマホで開く

開発サーバーが出力した `localhost` の URL をタップすると、Tailscale 経由でそのページがスマホで開きます。複数の開発サーバーをそれぞれ専用の HTTPS ポートで同時に開けて、`portless` にも対応しています。

</td>
<td width="40%" align="center">
  <img src="docs/ja/openurl.gif" width="240" alt="ターミナルの http://localhost:3000 をタップし、動いているストアのページをスマホで開く">
</td>
</tr>
<tr>
<td width="60%" valign="middle">

### ファイルパスをタップして開く

出力の中のファイルパスをタップすると、シンタックスハイライト付きのテキストや画像を Rex のテーマ色で表示し、共有・保存できます。

</td>
<td width="40%" align="center">
  <img src="docs/ja/fileview.gif" width="240" alt="出力の docs/preview.png をタップし、画像ビューアで開く">
</td>
</tr>
</table>

**ほかにも:**

- **通知から応答**: ペインが入力待ちになると Web Push で通知が届き、通知から直接答えられます。Mac を操作している間は通知しません
- **選択とコピー**: ターミナルの上で直接テキストを選んでコピーでき、URL も開けます
- **画面に合わせる**: 2 本指で拡大縮小し、出力を画面幅で折り返し、ペインの大きさを画面に合わせられます（Mac を使っている間は Mac の大きさに譲ります）
- **専用アプリは不要**: ホーム画面に追加すれば、普通のアプリのように開けます

## セットアップ

先に、Mac で Rex を起動し、Mac とスマホに [Tailscale](https://tailscale.com) を入れて同じアカウントでログインしておいてください。

あとは Mac で次のコマンドを実行します。

```sh
brew install akameco/tap/tailrex
tailrex setup
```

`tailrex setup` は LaunchAgent でサーバーを常駐させ、`tailscale serve` で tailnet に公開して URL と QR コードをターミナルに表示します（QR コードを出さないときは `--no-qr`、Tailscale 公開を省くときは `--no-serve` を付けます）。ビルド済みのパッケージを Homebrew から入れるため、数秒で終わります。

スマホで QR コードを読み取るか、表示された URL を開いてホーム画面に追加してください。

- **Android（Chrome）**: メニュー → **ホーム画面に追加**
- **iPhone / iPad（Safari）**: 共有 → **ホーム画面に追加**

スマホやタブレットからの初回アクセス時にはアプリ内にも案内が表示されます。

### 更新と管理

```sh
brew upgrade tailrex   # または tailrex update
tailrex qr             # tailnet の URL と QR コードを再表示
tailrex doctor         # 状態・接続・tailscale serve を確認
tailrex restart        # サーバーを再起動
tailrex logs -f        # ログを見る
tailrex uninstall      # 常駐と公開を止める（~/.tailrex/ の設定・鍵は残ります）
```

`brew upgrade tailrex`（や Homebrew の自動更新）で新しい版が入ると、常駐しているサーバーが 1 分以内に自動で切り替わります。すぐに反映したいときは `tailrex restart` を実行してください。

## 仕組み

```
スマホ / タブレット（PWA / ブラウザ）
   │  https://<mac>.<tailnet>.ts.net:7443     tailscale serve（tailnet の中だけ、TLS）
   ▼
tailrex server（127.0.0.1:7298、bun）
   ├─ アプリ（dist/）
   ├─ /api/control, /api/data  →  Rex の Unix ソケットへ WebSocket を中継
   ├─ /api/push/*               →  入力待ちの Web Push 通知・応答
   ├─ /api/preview/*            →  開発サーバープレビューの設定・選択・終了
   └─ /api/upload               →  /tmp/tailrex

   │  https://<mac>.<tailnet>.ts.net:<port>   tailscale serve（別 Origin、TLS）
   ▼
tailrex preview proxy（127.0.0.1:7299、bun） →  Rex が検知した開発サーバー
```

ブラウザは各ペインを Rex の Ghostty スナップショットから復元し、そのあとに届くバイト列を libghostty-vt に渡して canvas に描いています。開発サーバーのプレビューは、選択されたローカルサーバーごとに対象ポート（またはフォールバック `7444`、`portless` 経路は `7450–7999`）で別 Origin の `tailscale serve` HTTPS ポートに公開します。

## セキュリティ

tailrex を開ける人は Mac のシェルを使えてしまうので、既定では接続できる相手を絞っています。

- サーバーは `127.0.0.1` だけで待ち受けます。`tailscale serve` で tailnet の中から HTTPS で届くようにしているだけで、インターネットには公開しません。`tailscale funnel` は使わないでください
- Tailscale 経由の接続は、許可した `Tailscale-User-Login` のものだけを受け付けます。既定では Mac と同じ Tailscale ユーザーだけです。`TAILREX_ALLOWED_LOGINS` にカンマ区切りで書くと変えられます
- WebSocket と状態を変えるリクエストは、アプリ自身の Origin から来たものだけを受け付けます。ほかのサイトからターミナルを操作することはできません
- 静的ファイルには Content-Security-Policy や `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`frame-ancestors 'self'` を付けています。iframe に埋め込めるのは `TAILREX_FRAME_ORIGINS` に書いた Origin だけで、それらは今のペインに入力もできます。自分で作った拡張など、信頼できるものだけを書いてください
- 通知から返す答えには使い捨てのトークンを使います。トークンは 30 分で切れ、確認の内容が変わっていた場合は送りません
- 通知の本文はスマホの鍵で暗号化されるので、プッシュサービスからは読めません。VAPID の鍵と購読情報は `~/.tailrex/` にパーミッション `0600` で保存します。`TAILREX_VAPID_PUBLIC_KEY` と `TAILREX_VAPID_PRIVATE_KEY` を設定すればそちらを使います

## 設定

`TAILREX_*` の環境変数を付けて `tailrex setup` を実行すると `~/.tailrex/env`（パーミッション `0600`）に保存され、更新や再起動をしても引き継がれます。直接 `~/.tailrex/env` を編集したあとは `tailrex restart` で反映されます。

| 環境変数                     | 既定値                    | 説明                                                                                                                                               |
| ---------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TAILREX_PORT`               | `7298`                    | ローカルで待ち受けるポート                                                                                                                         |
| `TAILREX_HTTPS_PORT`         | `7443`                    | `tailscale serve` で使うポート（setup だけが使います）                                                                                             |
| `TAILREX_PREVIEW_PORT`       | `7299`                    | 開発サーバープレビュープロキシのローカル待ち受けポート                                                                                             |
| `TAILREX_PREVIEW_HTTPS_PORT` | `7444`                    | 開発サーバープレビュー用の既定／フォールバック `tailscale serve` HTTPS ポート（setup およびポート選択時に使用）                                    |
| `TAILREX_PREVIEW_MAX_PORTS`  | `8`                       | 同時に公開できる開発サーバープレビューの最大数                                                                                                     |
| `TAILREX_ALLOWED_LOGINS`     | Mac の Tailscale ログイン | 接続を許可する Tailscale ログイン（カンマ区切り）                                                                                                  |
| `TAILREX_PUSH_MAC_IDLE_SECS` | `60`                      | Mac がこの秒数以内に使われていたら通知しません                                                                                                     |
| `TAILREX_UPLOAD_DIR`         | `/tmp/tailrex`            | 送ったファイルの保存先                                                                                                                             |
| `TAILREX_UPLOAD_MAX_MB`      | `100`                     | 送れるファイルの大きさの上限（MiB）                                                                                                                |
| `TAILREX_FRAME_ORIGINS`      | なし                      | iframe に埋め込んで `postMessage` で文字やファイルを送ってよい Origin（カンマ区切り）。サイドパネルの拡張なら `chrome-extension://<ID>` を書きます |

## 注意

- 設定の「選んだタブを Mac でも表示する」がオンのときは、スマホでタブやペインを選ぶと Mac の Rex でもそのタブに切り替わります
- Ghostty のスナップショットの形式は、まだバージョン間の互換性が保証されていません。Rex を更新して表示が崩れたら、`vt/build.zig.zon` の ghostty を Rex と同じ版に上げた新バージョンの tailrex に更新してください

## 開発・フォーク

バグを見つけた場合は [GitHub Issues](https://github.com/akameco/tailrex/issues) からお知らせください。Pull Request は受け付けていません（PR タブは非公開にしています）。自分の環境に合わせて改良・カスタマイズしたい場合は、MIT ライセンスのもとで自由にフォークしてご利用ください。

ソースからのビルドやテスト、コード構成の詳細は [DEVELOPMENT.md](DEVELOPMENT.md) に書いています。

役に立ったら GitHub で Star をもらえると励みになります。

## クレジット

ターミナルのエミュレーションには [Ghostty](https://github.com/ghostty-org/ghostty) の libghostty-vt（MIT）を使っています。詳しくは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を見てください。Rex は Superlogical の製品で、Tailscale は Tailscale Inc. の商標です。このプロジェクトはどちらの会社とも関係ありません。

## ライセンス

[MIT](LICENSE)
