# cf-memory

[![CI](https://github.com/24taro/cf-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/24taro/cf-memory/actions/workflows/ci.yml) · [MIT License](LICENSE)

**別のPCでも、Claude CodeやCodexで前回の続きから作業できます。** 2台を同じcf-memoryにつなぎ、同じGitリモートを使う作業ディレクトリで新しいセッションを開くと、前回の最後の回答を引き継げます。フックを有効にすると、質問を書くたびにノートとスキルをキーワードで検索し、見つかった記憶を回答前に渡します。

[導入](README.ja.md#導入) · [仕組み](README.ja.md#仕組み) · [データの置き場所](README.ja.md#データの置き場所) · [English](README.md)

| やりたいこと | cf-memory の動き |
| --- | --- |
| 同じリポジトリで作業を再開する | コアメモリと前回のセッションの最終回答を渡します。 |
| 過去の判断と理由を調べる | 関連ノートを想起し、エージェントは保存済みの会話もキーワードで検索できます。 |
| Claude Code と Codex を切り替える | 同じインスタンスに接続すれば、両方からノートと会話履歴を参照できます。 |

Worker 1つ、D1 データベース2つ、R2 バケット1つで動きます。検索には SQLite FTS5 を使用し、日本語と英語に対応します。検索時に埋め込みの生成やモデルの呼び出しは行いません。MIT ライセンスの独立プロジェクトです。

初回リリースのサポート対象は、固定 API トークンを使う単一オーナー構成です。[チームモード](docs/TEAM-MODE.md) は実験的な機能です。

## 導入

### npm で始める

macOS または Linux（Windows は WSL）で、Node.js 22.12 以降の 22.x または 24 以上と npm を用意します。Claude Code 2.1.327 以降か、`/hooks` が使える Codex CLI を使えます。

```bash
npm install -g cf-memory
cf-memory setup
```

グローバルにインストールせずに始めるには `npx cf-memory setup` を使います。その場合、以降の `cf-memory` コマンドにも先頭に `npx` を付けてください。Cloudflare へのデプロイとクライアントの設定は、セットアップを実行したときに始まります。

- **新しく Worker を作る場合**は「Deploy on my Cloudflare account」を選びます。手元のPCに Bash、OpenSSL、curl、Cloudflare に Workers Paid プランが必要です。R2 が未設定なら、ダッシュボードの **Storage & databases → R2 → Overview** で利用を申し込みます。**Workers & Pages** では `workers.dev` サブドメインを設定します。セットアップ中に Cloudflare のログインを承認し、アカウントが複数あれば導入先のアカウント ID を入力してください。Worker、2つの D1 データベース、R2 バケットが作成されます。[R2 の利用開始手順](https://developers.cloudflare.com/r2/get-started/) · [サブドメインの設定](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#configure-workersdev) · [アカウント ID の確認](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/#copy-your-account-id)
- **別のPCを既存の Worker に接続する場合**は「Connect this computer to an existing Worker」を選びます。導入時に **Server** と表示された URL を入力します。所有者の API トークンは安全な方法で移し、入力内容が表示されない欄に貼り付けてください。npm でデプロイしたPCでは、URL は `~/.cf-memory/npm/deployment/.cf-memory.deployment.json` の `origin`、トークンは同じディレクトリの `.cf-memory.secrets` にあります。Git 版で作成した Worker にも接続できます。
- **接続したクライアントを起動します。** Claude Code は再起動してください。Codex は `cf-memory codex`（npx 版は `npx cf-memory codex`）で起動し、`/hooks` で cf-memory のフックを承認します。普段どおり `codex` と入力して起動する場合は、先にシェルで `eval "$(cf-memory env)"`（npx 版は `eval "$(npx cf-memory env)"`）を実行してください。

Worker だけを導入するには `cf-memory deploy` を使います。npm 版の Worker を更新するときは、デプロイしたPCで `npm install -g cf-memory@latest`、`cf-memory deploy` の順に実行します。npx 版は `npx cf-memory@latest deploy` です。更新時や中断した導入を再開するときは、同じPCの `~/.cf-memory/npm/deployment` を残してください。各PCのフックは `cf-memory connect`（npx 版は `npx cf-memory@latest connect`）で更新します。Git 版から切り替える場合は、Claude Code のマーケットプレイスに古いチェックアウトが登録されていないか確認してください。

### Git から導入する

**必要なもの。** R2 を有効にした Workers Paid プラン、Git、Bash、Node.js 22.12 以降の 22.x または 24 以上と npm、OpenSSL、curl。クライアントは Claude Code 2.1.327 以降か、`/hooks` が使える Codex CLI を用意します。以下の引き継ぎ手順は Codex CLI 0.170.0 と 0.172.0 で確認済みです。

導入先の Cloudflare アカウントで **Workers & Pages** を開き、`workers.dev` サブドメインが設定されていることを確認します。[サブドメインの設定手順](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#configure-workersdev)

```bash
git clone https://github.com/24taro/cf-memory.git
cd cf-memory
```

Cloudflare のログインで使えるアカウントが1つなら `./install.sh` を実行します。複数ある場合は、`YOUR_ACCOUNT_ID` を導入先のアカウント ID に置き換えます。[アカウント ID の確認手順](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/#copy-your-account-id)

```bash
CLOUDFLARE_ACCOUNT_ID=YOUR_ACCOUNT_ID ./install.sh
```

Cloudflare のログインを求められたら承認してください。インストーラーがストレージを作成し、Worker をデプロイして API トークンを保存し、見つかったクライアントを接続します。Worker だけを導入する場合は `./install.sh --no-client` を使います。

Claude Code 2.1.327 未満が `PATH` にあると、Codex だけを使う場合でもデプロイ前に停止します。Claude Code を更新するか、旧版の `claude` をそのシェルの検索パスから外し、`codex` が使える状態でインストーラーを実行してください。

- **Claude Code**は導入後に再起動します。
- **Codex**は、表示された `export` 2 行をシェルで反映してから起動し、`/hooks` で cf-memory のフック4件を承認します。

### 引き継ぎを試す

Git リポジトリで Claude Code または Codex を開き、2つのセッションで次のように話しかけます。

| セッション | 入力するメッセージ |
| --- | --- |
| 最初 | 疎通確認の名前は「青いランタン」です。最終回答でこの名前を復唱してください。 |
| 次 | 疎通確認の名前は何だった？ ツールを使わずに答えてください。 |

最初の回答が終わったらセッションを閉じ、同じリポジトリで次のセッションを開きます。開始時のフックが前回の回答を渡すので、エージェントは **青いランタン** と答えられます。同じインスタンスに接続していれば、使用するクライアントを切り替えても引き継げます。

前回の名前が出てこないときは `cf-memory doctor`（npx 版は `npx cf-memory doctor`）を実行してください。Git 版では、チェックアウト内で `node cf-memory-agent/scripts/agent.mjs doctor` を実行します。`auth.reachable` でサーバーに接続できているか、`clients` で使っているクライアントのフックが登録されているかを確認します。Codex ではさらに `/hooks` で承認状態を確かめ、上の2セッションの手順でもう一度試します。

さらに前の会話は `log_search` で「青いランタン」のようなキーワードを検索します。今後の質問でも参照したい決定事項は、ノートに保存しておくと想起の対象になります。

### Git 版を更新する・中断した導入を再開する

最新の変更を同じチェックアウトに取り込み、`./install.sh` をもう一度実行します。`.cf-memory.secrets` にはトークン、`.cf-memory.deployment.json` には Worker、2つの D1 の ID、R2 バケットの名前、管轄、作成日時を保存します。インストーラーは Worker 更新前とデータベース移行前に、保存先を照合します。

別のチェックアウトへ移る場合は、この2ファイルをコピーし、元の Cloudflare アカウントを選択してください。Claude Code を再接続するときは、登録済みマーケットプレイスの参照元も新しい場所に変更します。トークンの更新手順は [Security](SECURITY.md) にあります。

初回導入が中断した場合は、作成済みの予約・デプロイ先・トークンの各ファイルを残し、同じチェックアウトで再実行してください。旧版で `.cf-memory.secrets` だけがある場合は、前回の導入時に表示された Worker URL を指定します。その URL とトークンの両方を確認してからデプロイ先を記録します。

```bash
./install.sh --existing-url https://cf-memory.your-subdomain.workers.dev
```

インストーラーはクライアントごとに MCP 登録とフック導入の結果を表示します。Codex が再承認を求めたら `/hooks` で確認してください。

## 仕組み

1. **記録**。フックが発言と最終回答のテキストを、1件ごとの上限内で保存します。ツール操作は1行、失敗した出力は抜粋を保存します。送信前に、よくある秘密情報の形式を手元で伏せます。
2. **想起**。プロンプトのたびにノートとスキルをキーワードで探し、関連する情報を渡します。セッション開始時にはコアメモリと、同じリポジトリの前回セッションの最後の回答を渡します。
3. **検索**。もっと前の文脈が要るとき、エージェントは残した会話そのものを探します（`log_search`、`log_read`）。後からも使う決定事項はノートに保存できます（`notes_put`）。

![フックが会話の記録と検索をWorkerに依頼し、関連ノートが回答前にクライアントへ戻ります。会話ログと記憶はD1、スキルの添付ファイルはR2に保存します。](docs/how-it-works.ja.png)

検索はキーワードのみです。SQLite FTS5 の trigram 索引を使い、1〜2 文字の語は部分一致で補います。日本語と英語の両方で動きます。複数のノートが一致したときは、閲覧回数、ノートの成熟度、最終更新日も順位に影響します。古いノートの順位が下がっても、後から検索できます。判断が変わったときは、ノートを更新するか、どのノートが古い判断を置き換えたかを記録できます。

## データの置き場所

フックは会話データを自分の Worker に送信します。会話データは自分の Cloudflare アカウントの D1 に、スキルの添付ファイルは R2 に保存されます。想起したテキストはクライアントのコンテキストに入り、そのクライアントのモデルとデータの設定に従います。Web 画面は Google Fonts を読み込み、ノート内に外部画像があればその配信元にも接続します。

npm で接続した各PCには、所有者の API トークンが `~/.cf-memory/npm/connection.json` に保存されます。デプロイしたPCには `.cf-memory.secrets` にもトークンが残ります。保存先は npm 版では `~/.cf-memory/npm/deployment/`、Git 版ではチェックアウトの直下です。Claude Code の接続先に設定したトークンは、ユーザーの MCP 設定（既定は `~/.claude.json`、`CLAUDE_CONFIG_DIR` を設定している場合はその中の `.claude.json`）にも保存されます。これらのファイルは非公開で扱ってください。[所有者トークンの交換手順](SECURITY.md#rotate-the-owner-token)

### 会話ログを削除する

発言と最終回答に自動削除期限はありません。日次処理は `LOG_ACTION_RETENTION_DAYS`（既定は90日）より古いツール操作とエラーの抜粋を削除します。個別の会話ログは D1 で管理します。

会話ログとは別に、クライアントが Capture API に送った原典イベントは、既定で受信から7日間保持します。期限切れになった原典は読み取り対象から外れ、日次処理で削除されます。保存済みの来歴は残ります。

1. 作業中は接続済みのクライアントを終了し、ローカルキューの `~/.cf-memory/v3/spool/`（または `$CF_MEMORY_AGENT_HOME/spool/`）を確認します。このプロファイルの両クライアントについて、送信待ち・保留・拒否済みのログをすべて破棄する場合は、再起動前に `spool` ディレクトリを削除してください。送信待ちのログが残っていると、再びアップロードされることがあります。会話の記録とログの送信を止めるには `CF_MEMORY_LOG_ENABLED=false` を設定します。自動想起が有効な間は、プロンプトから取り出した検索用テキストを Worker に送ります。こちらも止めるには `CF_MEMORY_RECALL_ENABLED=false` を設定してください。各クライアントの環境変数、またはプロファイルの設定ファイル（既定は `~/.cf-memory/v3/config.json`）で指定できます。
2. `log_search` で対象のエントリIDを確認します。Cloudflare で `LOGS` バインディングの D1 データベース（既定は `cf-memory-logs`）のコンソールを開き、先に `SELECT` を実行します。`123` を確認した行IDに置き換えてから `DELETE` を実行してください。検索インデックスからも該当行が削除されます。

   ```sql
   SELECT rowid, user_id, client, kind FROM log_entries WHERE id = '<entry-id>';
   DELETE FROM log_entries WHERE rowid = 123 AND id = '<entry-id>';
   ```

   この操作の対象は稼働中のデータベースです。[D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)、バックアップ、別途保存したノートにはコピーが残る場合があります。

## 費用

Workers Paid プランを使用します。利用量は、リクエスト数、D1 の読み書き行数、R2 の保存容量と操作数によって変わります。各サービスの基本枠と超過料金は Cloudflare の料金表で確認できます。
[Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [D1](https://developers.cloudflare.com/d1/platform/pricing/) · [R2](https://developers.cloudflare.com/r2/pricing/)

## アンインストール

クライアントを終了し、接続を解除するPCでフックと MCP 登録を順に外します。npm 版の `cf-memory uninstall` は 0.2.1 以降で使えます。

| クライアント | npm 版でフックを外す（npx 版は先頭に `npx`） | Git 版でフックを外す（チェックアウト内で実行） | MCP 登録を外す |
| --- | --- | --- | --- |
| Claude Code | `cf-memory uninstall --client claude-code` | `node cf-memory-agent/scripts/agent.mjs uninstall --client claude-code` | `claude mcp remove cf-memory --scope user` |
| Codex | `cf-memory uninstall --client codex` | `node cf-memory-agent/scripts/agent.mjs uninstall --client codex` | `codex mcp remove cf-memory` |

Codex 用の `export` 行や `cf-memory env` の呼び出しをシェルの設定に追加した場合は、その行を削除して新しいシェルを開きます。このPCの全クライアントを切り離したら、`~/.cf-memory/npm/connection.json` を削除して npm 版に保存したトークンを消します。グローバルに入れたパッケージは `npm uninstall -g cf-memory` で削除します。ローカルの送信待ちログと診断データは、既定では `~/.cf-memory/v3` に残ります。

**Cloudflare 上のインスタンスを削除する場合**は、接続しているすべてのPCがその Worker を使えなくなります。導入先のアカウントを開き、Worker 名、2つの D1 の ID、R2 バケットを `.cf-memory.deployment.json` で照合してください。このファイルは npm 版なら `~/.cf-memory/npm/deployment/`、Git 版ならチェックアウト直下にあります。Worker を削除し、データも消す場合は両方の D1 を削除して R2 バケットを空にしてから削除します。このインスタンス用に作成した Access アプリケーションや独自ドメインの設定も片付けます。Worker を使い続ける間はデプロイ情報と `.cf-memory.secrets` を手元に保管し、運用を終えた時点で削除してください。

## そのほか

- [Web 画面(Cloudflare Access)](docs/WEB-ACCESS.md)
- [チームで使う（実験的機能）](docs/TEAM-MODE.md)
- [エージェントプラグイン](cf-memory-agent/README.md)
- [バックアップと復元](cf-memory-agent/README.md#back-up-and-restore-memory)。ノート、スキル、添付、来歴を別のインスタンスへ移せます。
- [セキュリティ](SECURITY.md)

## ローカル開発

2つのローカル D1 にマイグレーションを適用し、開発専用トークンを作成してから Wrangler を起動します。

```bash
npm ci
npm run db:apply:local
npm run db:logs:apply:local
if [ ! -e .dev.vars ]; then
  (umask 077; printf 'API_TOKEN=%s\n' "$(openssl rand -hex 32)" > .dev.vars)
fi
npm run dev
```

別のターミナルから、保存済みのクライアント設定に手を加えずに疎通確認できます。

```bash
sed -n 's/^API_TOKEN=/Authorization: Bearer /p' .dev.vars |
  curl -fsS -H @- http://localhost:8787/api/v1/whoami
```

依存関係の導入後、型チェックとテストを実行できます。

```bash
npm run typecheck
npm test -- --maxWorkers=1
```

## ライセンス

[MIT](LICENSE)
