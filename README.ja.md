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

<p align="center">
  <img src="docs/ja/terminal.png" width="240" alt="スマホで開いた Rex の Claude Code セッションと下部ドック・補助キー">
  <img src="docs/ja/snippets.png" width="240" alt="ワンタップで送るショートカットシート">
  <img src="docs/ja/sidebar.png" width="240" alt="許可待ちペインを表示しているセッション一覧">
</p>

## セットアップ

先に、Mac で Rex を起動し、Mac とスマホに [Tailscale](https://tailscale.com) を入れて同じアカウントでログインしておいてください。

あとは Claude Code や Codex、Antigravity などのエージェントに、次の文を貼ってください。

```
https://github.com/akameco/tailrex をこの Mac にセットアップして
```

エージェントは次の手順を進めます。

```sh
brew install akameco/tap/tailrex
tailrex setup
```

`tailrex setup` は LaunchAgent でサーバーを常駐させ、`tailscale serve` で tailnet に公開して URL と QR コードをターミナルに表示します（QR コードを出さないときは `--no-qr`、Tailscale 公開を省くときは `--no-serve` を付けます）。ビルド済みのパッケージを Homebrew から入れるため、数秒で終わります。

スマホで QR コードを読み取るか、表示された URL を開いてホーム画面に追加してください。

- **Android（Chrome）**: メニュー → **ホーム画面に追加**
- **iPhone / iPad（Safari）**: 共有 → **ホーム画面に追加**

スマホやタブレットからの初回アクセス時にはアプリ内にも案内が表示されます。ここは端末での操作なので、エージェントではなく自分で行います。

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

## 機能

- libghostty-vt により Claude Code や vim を Mac と同じ表示で利用可能。Mac の Rex テーマへの自動同期や内蔵等幅フォント（JetBrains Mono、Fira Code、IBM Plex Mono、Geist Mono）の選択に対応
- 下部の補助キーバー（Esc、Ctrl、矢印、スワイプで追加キー）、ワンタップのショートカット（定型文）、IME のインライン変換プレビューと入力欄タップでのキーボード起動
- 2 本指での拡大縮小、画面幅での折り返し、画面サイズへの追従（Mac を使っている間は Mac の大きさに譲る設定あり）
- セッション・タブ・ペインの切替・作成・分割・並び替え・終了、検索、状態ごとの一覧、入力待ちペインへのワンタップ移動
- 画面上のテキスト選択・コピー・URL のオープン、ターミナル出力のファイルパスをタップしてシンタックスハイライト付きテキストや画像を表示（Rex テーマ色同期・共有・保存に対応）
- 写真やファイルを Mac に送信
- 入力待ちになったペインを Web Push で通知し、通知から直接応答可能（Mac を操作中は抑制）
- セッション内で動いている開発サーバーを専用の Tailscale HTTPS ポートで複数同時にプレビュー（`portless` 連携対応）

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
