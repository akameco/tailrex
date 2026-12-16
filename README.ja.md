<p align="center">
  <img src="web/icon.svg" width="112" height="112" alt="">
</p>

<h1 align="center">rex-web</h1>

<p align="center">
  Mac の <a href="https://superlogical.com">Rex</a> のセッションを、スマホから。<br>
  Claude Code の許可を通知から返し、長い出力を読み、スクショを送る。Tailscale の中だけで、インターネットには出さない。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/terminal.png" width="260" alt="スマホで開いた Rex のセッションと補助キー">
  <img src="docs/search.png" width="260" alt="スクロールバックの検索">
  <img src="docs/snippets.png" width="260" alt="ワンタップで送る定型文">
</p>

> Rex の非公式なコンパニオンです。画面はブラウザの言語に合わせて日本語か英語になり、サイドバーの下部設定からいつでも切り替えられます。

## できること

**呼ばれたらわかる**
- ペインが入力待ちになったとき・作業を終えたときに Web Push で通知。Mac を使っている間は送らない
- Claude Code の許可の確認には、通知に **許可 / 拒否** のボタンが付く。サーバーは同じ確認がまだ出ていることを確かめてからキーを送る
- 一覧画面下部のガラスバーに **設定（`⚙`）**・**検索（`🔍`）**・**新規セッション（`＋`）**・**状態別一覧（`👁`）** を集約し、入力待ちやエラーがあると青い通知ドットで知らせる

**スマホで使えるターミナル**
- [libghostty-vt](https://github.com/ghostty-org/ghostty) を WebAssembly にして描画。色・全角・代替画面・マウスまで Mac と同じ
- キーボード切替・Esc・Tab・Ctrl・Alt・Shift・矢印・Enter を備えた補助キー。IME やソフトキーボード入力時以外は 1 行にたたまれ、画面を広く使える
- マウスを読むプログラム（Claude Code のボタン、vim、less）には、タップをクリックとして送る
- 2 本指で拡大。拡大後の大きさで描き直すので文字がぼけない
- **読みやすい表示**（↩︎）: Mac のターミナルの大きさは変えずに、中身をスマホの幅で折り返し直す
- **この画面の大きさに合わせる**: ペインをスマホの大きさにする。Mac を触ると Mac の大きさに戻り、スマホを触るとまた合わせる
- スクロールバック中は右下に**一番下へ戻る**（`↓`）ボタンを表示

**読む・コピーする**
- 長押しでスクロールバックをテキストで開く。OS の選択・コピー、検索、URL リンクのタップが使える。メニューの「テキストを選択…」からも開ける
- Claude Code のようにマウスのドラッグを読むアプリでは、長押しのあと指を動かすと、アプリの中で選択できる。アプリが改行の入っていない元のテキストをコピーし、それがこの端末のクリップボードに入る（下の OSC 52）。選んだあとは両端のハンドルで範囲を直せる
- ターミナル上で URL をタップ（デスクトップでは `Cmd/Ctrl + クリック`）して開く・コピーでき、ダブルタップで単語、トリプルタップで論理行を選択できる。選択したテキストはそのまま端末のクリップボードにコピーされ、折り返された URL は 1 行としてコピーされる
- Claude Code・vim・tmux などのアプリがコピーしたテキスト（OSC 52）も、この端末のクリップボードに入る。Mac 側で選択したときもスマホに届く。ページが前面にないときは、次にページへ戻って触れたときにコピーされる

**Mac に送る**
- 添付アイコンか Android の共有メニューから、写真・スクショ・ファイルを `/tmp/rex-web` に送り、そのパスをターミナルに入力する。AI CLI ペイン（Claude Code・Codex・Antigravity など）では、ログやテキストは中身をそのまま貼り付け、画像は 1 件ずつパスを貼り付けて取り込ませるため、許可確認なしで渡せる
- 定型文アイコン: `/clear`、`continue`、`git status` などを Enter 付きでワンタップで送る。追加・削除できる
- 文字のキー（初期は `/` `-`）は長押しで中身を変えられる。Enter は付けずに入力する。空にすると元に戻る

**セッションの管理**
- スマホではカード型のセッション一覧とターミナルを 2 層遷移で往復でき、OS の「戻る」操作でそのまま一覧に戻れる。下部のアイコン専用ペインピルの隣にあるタブ切替ボタンをタップするとフローティングのタブ切替ピルが開き、Claude Code・Antigravity・Codex・Vercel・シェルなど Rex 上で動作中のツールアイコンを自動表示する
- セッションとタブの作成・名前変更・並べ替え・終了、ペインの分割と終了
- ホーム画面に追加できる PWA。ビルドし直すと更新を知らせる

## はじめかた

必要なもの: Rex が動いている Mac、Mac とスマホの [Tailscale](https://tailscale.com)、[bun](https://bun.sh)。

```sh
git clone https://github.com/akameco/rex-web && cd rex-web
bun run setup
```

`setup` は、アプリのビルド（[zig](https://ziglang.org) 0.17 が無ければビルド済みの `rexvt.wasm` をダウンロード）、LaunchAgent でのサーバーの常駐、`tailscale serve` での tailnet への公開を行い、開く URL を表示する。スマホの Chrome でその URL を開き、「ホーム画面に追加」する。

状態の診断: `bun run doctor`、やめるとき: `bun run uninstall`

## 仕組み

```
スマホ（PWA）
   │  https://<mac>.<tailnet>.ts.net:7443     tailscale serve（tailnet の中だけ、TLS）
   ▼
server/server.ts（127.0.0.1:7298、bun）
   ├─ アプリ（dist/）
   ├─ /api/control, /api/data  →  Rex の Unix ソケットへ WebSocket を中継
   ├─ /api/push/*               →  入力待ちの Web Push
   └─ /api/upload               →  /tmp/rex-web
```

ブラウザは各ペインを Rex の Ghostty スナップショットから復元し、そのあとのバイト列を libghostty-vt に流して canvas に描く。プログラムの状態（working / blocked / done）は OSC 7501 で Rex に報告される。Claude Code は自分で報告する。

## セキュリティ

rex-web を開ける人は Mac のシェルを使えるので、既定で閉じている。

- サーバーは `127.0.0.1` だけで待ち受ける。`tailscale serve` で tailnet の中から HTTPS で届くようにするだけで、インターネットには出さない（`tailscale funnel` は使わないこと）
- Tailscale 経由の接続は、ループバック経由かつ許可した `Tailscale-User-Login` に限る。既定は Mac の Tailscale ユーザー。`REX_WEB_ALLOWED_LOGINS`（カンマ区切り）で変えられる
- WebSocket と、状態を変えるリクエストは、アプリ自身の Origin（`Host` および HTTPS プロトコル）からのものだけを通す。静的配信には厳格な Content-Security-Policy、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、iframe 埋め込み禁止（`frame-ancestors 'self'` / `X-Frame-Options: SAMEORIGIN`）を適用する。例外は `REX_WEB_FRAME_ORIGINS` に書いた Origin で、埋め込みと今のペインへの入力ができる。自分の拡張など、信頼できるものだけを書く
- 通知からの返答は使い捨てのトークンで、30 分で切れ、確認の内容が変わっていたら送らない
- プッシュの本文はスマホの鍵で暗号化され、プッシュサービスには読めない。VAPID の鍵や購読情報は `.rex-web/` に `0600` で保存する。`REX_WEB_VAPID_PUBLIC_KEY` と `REX_WEB_VAPID_PRIVATE_KEY` があればそちらを使う

## 設定

| 環境変数 | 既定 | |
| --- | --- | --- |
| `REX_WEB_PORT` | `7298` | ローカルのポート |
| `REX_WEB_HTTPS_PORT` | `7443` | `tailscale serve` のポート（setup だけが使う） |
| `REX_WEB_ALLOWED_LOGINS` | Mac の Tailscale ログイン | 接続を許すログイン |
| `REX_WEB_PUSH_MAC_IDLE_SECS` | `60` | Mac がこれより最近使われていたら通知しない |
| `REX_WEB_UPLOAD_DIR` | `/tmp/rex-web` | 送ったファイルの置き場所 |
| `REX_WEB_UPLOAD_MAX_MB` | `100` | 送れるファイルの大きさの上限 |
| `REX_WEB_FRAME_ORIGINS` | なし | iframe に埋め込み、`postMessage` で文字とファイルを送ってよい Origin（カンマ区切り）。サイドパネルの拡張なら `chrome-extension://<ID>` |

## 開発

```sh
bun install
bun run build        # vt/ を zig で wasm にし、web/ を dist/ にまとめる
bun run start        # サーバーを前面で起動
bun run check        # 型チェックと単体・結合テスト
bun run doctor       # Rex・wasm・LaunchAgent・サーバー・Tailscale の状態を診断
```

| パス | |
| --- | --- |
| `vt/src/rexvt.c` | libghostty-vt の薄いラッパー。スナップショットの復元、JS へのセル、折り返し直し、formatter |
| `web/src/rex.ts` | Rex API（control / data の WebSocket） |
| `web/src/terminal-view.ts` | 1 つのペイン: ストリーム、描画、選択、拡大、読みやすい表示 |
| `web/src/renderer.ts` | canvas への描画 |
| `web/src/main.ts` | アプリ本体 |
| `server/server.ts` | 中継・認証・静的ファイル |
| `server/notify.ts` | 入力待ちを見張り、Web Push を送り、返答を受ける |

Rex の API 仕様は、ソケットの `/llms.txt` にある: `curl --unix-socket ~/Library/Application\ Support/rex/server.sock http://localhost/llms.txt`

## 注意

- 「選んだタブを Mac でも表示する」がオンのとき、タブやペインを選ぶとセッションのアクティブなタブも切り替わる
- Ghostty のスナップショット形式はまだ互換性の保証がない。Rex を更新して表示が崩れたら、`vt/build.zig.zon` の ghostty を Rex が使う版に合わせて上げる

## クレジット

ターミナルのエミュレーションは [Ghostty](https://github.com/ghostty-org/ghostty) の libghostty-vt（MIT、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。Rex は Superlogical の製品で、このプロジェクトは Superlogical とは関係ありません。

## ライセンス

[MIT](LICENSE)
