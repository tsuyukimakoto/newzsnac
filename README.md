# Newzsnac

Newzsnac は RSS/Atom、Hacker News、Bluesky、Zenn をローカルの SQLite に収集する個人用ニュースリーダーです。収集済みの記事はネットワークや LM Studio が停止していても閲覧、検索、既読、保存を操作できます。LM Studio に Qwen が読み込まれている場合は、日本語要約、ラベル、優先度判定、新着の外国語記事の翻訳も実行します。本文を翻訳してから、その文脈を踏まえてタイトルを翻訳します。収集済みの記事は `t` キーで翻訳できます。

## 主な機能

- RSS/Atomフィード、フィードを公開するWebサイト、Hacker News、Bluesky、Zennを情報源として登録
- 記事の収集、本文保存、検索、既読管理、保存、関心の記録をSQLiteへ集約
- 公開日時、要約、見出しと説明から成るKEY POINTSを中心にしたIndexと記事ペイン
- 分析済み、準備中、取得失敗、分析失敗を分けたIndexと、失敗記事の個別再試行
- `j`、`k`を中心としたキーボード操作と、原文確認を後工程へ分ける「あとで読む」一覧
- 保存済み全文のアプリ内表示と、公開元を新しいタブで開く二つの読み方
- LM Studioによる日本語要約、ラベル、優先度判定、翻訳
- 「気になった」記事との意味的な近さに基づく未読記事の推薦
- 選択中の記事についてローカルLLMと問答し、別のAI Chatへ渡す文章を生成
- CLIとOpenClawから、画面と同じ検証済みの操作を実行
- SQLiteのオンラインバックアップと復元

## 考え方

Newzsnacは、情報を集める処理と読む操作を分離したローカルファーストのアプリケーションです。SQLiteを正本とし、一度収集した記事はネットワーク接続や情報源の状態にかかわらず読めます。LM Studioも任意の補助機能として扱い、停止中の分析ジョブは保持しながら、収集済み記事の閲覧や整理を継続できます。

推薦では、一般的なIT記事であることを読む理由にはしません。利用者が明示的に「気になった」と記録した記事を基準に、内容が十分近い未読記事だけへ「読むべきかも？」を表示します。固定の上位件数ではなく類似度の閾値で判定し、根拠になった記事と類似度も表示します。推薦や要約は判断材料であり、購読、既読、保存、関心の状態をAIが自動で変更することはありません。

記事、要約、ベクトル、問答履歴はローカルのSQLiteに保存されます。分析、埋め込み、記事問答は設定したLM Studioへ送られますが、外部のAI Chatへ自動送信しません。このアプリケーションは個人の端末での利用を前提とし、Webサーバーは初期状態でループバックアドレスだけを使用します。

## 起動

必要な環境は Node.js 24 以降です。mise を使う場合は、リポジトリに固定されたバージョンを利用できます。

```sh
mise install
mise run setup
mise run start
```

ブラウザーで [http://127.0.0.1:4317](http://127.0.0.1:4317) を開きます。`mise run start` はビルド後、次の三つをまとめて起動します。

- Web 画面と操作 API
- 10秒ごとに登録済み情報源を確認する収集ワーカー
- 2秒ごとに分析・翻訳ジョブを確認する分析ワーカー

同じLAN内の端末から開く場合は、すべてのIPv4ネットワークインターフェースで待ち受ける起動タスクを使います。

```sh
mise run start:lan
```

起動ログの `web.ready` に、別の端末から開けるURLが表示されます。ネットワークインターフェースが複数ある場合は、URLも複数表示されます。

```text
[08-26 12:34:56] INFO web.ready host="0.0.0.0" port=4317 urls="http://192.168.1.20:4317"
```

表示されたURLを同じLAN内の端末で開きます。この起動方法では認証なしで記事、設定、操作APIへアクセスできるため、信頼できるLAN内だけで使用してください。通常の `mise run start` は引き続き `127.0.0.1` だけで待ち受けます。

起動完了、収集、記事分析、推薦など、アプリケーションの動作を把握できる出来事は、起動したターミナルへ日時付きのINFOログとして出力します。

```text
[08-23 10:00:00] INFO collection.complete sources=2 articles=12 new=4 failed=0 duration="1.23s"
[08-23 10:00:09] INFO analysis.complete article=7 title="記事タイトル" duration="8.47s" tok/s=32.5 priority=91
[08-23 10:00:10] INFO recommendation.complete article=7 source=3 duration="2ms" score=0.923
```

収集ログの`articles`は情報源で見つかった記事数、`new`はSQLiteへ初めて追加した記事数です。分析ログの`priority`はLM Studioが返した0から100の読む優先度です。`tok/s`はLM Studioが生成速度を返した場合だけ表示されます。推薦ログの`article`は対象記事、`source`は根拠になった「気になった」記事、`score`は-1から1の類似度です。推薦表示の閾値未満でも、計算して保存したスコアはログに出力します。初期設定では処理対象がない定期確認は表示しません。情報源の取得失敗は`WARN`、ジョブやサービスの失敗は`ERROR`で表示します。

ログは`DEBUG < INFO < WARN < ERROR`の順で、`NEWSZNAC_LOG_LEVEL`に指定したレベル以上だけを表示します。初期値は`info`です。定期ポーリングを件数と所要時間付きで確認する場合は、次のように起動します。

```sh
NEWSZNAC_LOG_LEVEL=debug mise run start
```

`DEBUG`と`INFO`は標準出力、`WARN`と`ERROR`は標準エラー出力です。すべてを一つのファイルへ保存する場合は`mise run start > newzsnac.log 2>&1`のように両方をリダイレクトします。CLI、停止コマンド、HTTP APIが返すJSONはログではないため、この設定では抑制されません。

別のターミナルから停止する場合は、同じプロジェクトのディレクトリで次を実行します。

```sh
mise run stop
```

Web、収集ワーカー、分析ワーカーがまとめて正常終了します。すでに停止している場合も成功扱いです。`mise run start` を実行したターミナルで `Ctrl-C` を押して停止することもできます。

## 最初の情報源を追加する

1. 左下の「情報源を追加」を押す
2. RSS/Atom またはWebサイトのURL、`https://news.ycombinator.com`、Zenn URL、Blueskyハンドルのいずれかを入力する
3. 「内容を確認」で取得先、最近の記事、推定週間件数を確認する
4. 「この情報源を追加」を押す

追加した情報源は10秒以内に最初の収集対象になります。画面の総記事数、未読数、保存数、情報源別件数は SQLite の内容から集計されます。初期状態ではすべて0件です。

## ローカルLLM

LM Studio が停止している場合も、収集と閲覧は動作します。要約と翻訳を使う場合は LM Studio で Qwen を読み込み、OpenAI互換のローカルサーバーを `http://127.0.0.1:1234/v1` で起動します。初期値の `qwen` を名前に含むモデルが読み込まれている場合は、その実際のモデルIDを自動選択します。別名のモデルを使う場合は、起動前に指定します。

```sh
NEWSZNAC_LM_STUDIO_MODEL='実際のモデルID' mise run start
```

画面左下に `SQLite · ローカルLLM (モデルID)` と表示されれば接続済みです。`ローカルLLM 未接続` の場合、分析ジョブは SQLite に残り、接続後に再試行されます。

記事分析ではモデルの推論出力を無効にし、JSON Schemaに沿った最終回答だけを保存します。長い記事は保存本文を変更せず、分析時だけ冒頭と末尾を残して既定で12,000文字以内に収めます。

### oMLXとAPIキー

macOSでoMLXのOpenAI互換APIを使う場合は、oMLXを起動し、ターミナルで次のコマンドを実行して、表示されるプロンプトにoMLXのAPIキーを入力します。入力したキーは画面に表示されず、macOSのKeychainに保存されます。キーを更新するときも同じコマンドを使います。

```sh
security add-generic-password -U -s com.tsuyukimakoto.newzsnac.local-llm -a api-key -w
```

`.env`に次を設定し、モデル名はoMLXのモデルIDに合わせます。ポートが異なる場合はURLも合わせて変更します。キー自体は`.env`に書きません。

```dotenv
NEWSZNAC_LM_STUDIO_URL=http://127.0.0.1:8000/v1
NEWSZNAC_LM_STUDIO_MODEL=使用するモデルID
NEWSZNAC_LLM_KEYCHAIN_ENABLED=true
```

`mise run start`で起動し、画面左下の接続表示を確認します。すでに起動中なら`mise run stop`で停止してから起動し直します。Keychainへのアクセスを求められた場合は許可してください。モデル一覧、分析、翻訳、問答、埋め込みに同じキーを使用します。推薦用の埋め込みを使う場合は、oMLXにも対応する埋め込みモデルを用意し、そのモデルIDを`NEWSZNAC_EMBEDDING_MODEL`に指定してください。認証不要のサーバーに戻す場合は`NEWSZNAC_LLM_KEYCHAIN_ENABLED=false`にします。

## 気になった記事と「読むべきかも？」

記事ペインの「気になった」または`i`キーで、保存・既読とは別に関心を記録できます。左側の「気になった」から後で一覧できます。

内容が近い未読記事へ「読むべきかも？」を表示するには、LM Studioで埋め込みモデルを読み込み、そのモデルIDを指定して起動します。埋め込みにはOpenAI互換の`/v1/embeddings`を使い、記事本文とベクトルはこの端末の外へ送りません。

```sh
NEWSZNAC_EMBEDDING_MODEL='LM Studioで読み込んだ埋め込みモデルID' mise run start
```

初回起動後は記事を背景でベクトル化します。「気になった」記事と類似度0.86以上の未読記事が「読むべきかも？」へ現れ、根拠になった記事名と類似度を確認できます。記事ごとに閾値だけで判定するため、固定の表示件数や上位件数による打ち切りはありません。埋め込みモデルを停止しても、収集、閲覧、検索、関心フラグの変更は継続します。再起動後に未処理ジョブが再試行されます。

埋め込みの処理は「気になった」記事と未読記事を優先し、分析や推薦計算と交互に進みます。指定したモデルがローカルLLMのモデル一覧にない間は、埋め込みジョブを待機させます。モデルIDは一覧に表示される名前と一致させてください。

閾値を調整する場合は`NEWSZNAC_RECOMMENDATION_SIMILARITY_THRESHOLD`へ`-1`から`1`の値を指定します。モデルや入力形式を変更してベクトルを再生成する場合は、`NEWSZNAC_EMBEDDING_INPUT_VERSION`を新しい値へ変更します。旧ベクトルは保持されますが、現在のモデルと入力版の推薦だけが表示されます。

## 記事を読み進める

初めて開いたときは「読むべきかも？」を表示します。「すべての記事」と「読むべきかも？」のどちらかを選ぶと、次回もその一覧を開きます。設定はブラウザーに保存されます。

通常のIndexには本文取得と分析が完了した記事だけが表示されます。分析待ちの記事は左側の「準備中」、本文を取得できなかった記事は「取得失敗」、分析の再試行上限に達した記事は「分析失敗」から確認できます。「取得失敗」で「本文を再取得」を押すと元URLへ再度アクセスします。「分析失敗」で「分析を再試行」を押すと、保存済み本文を使って分析をやり直します。どちらも再試行後は「準備中」へ移り、分析完了後に通常のIndexへ表示されます。

要約またはキーポイントが「...」などの省略記号だけの場合、分析結果を保存せず最大5回まで試行します。最後の試行でも同じ場合は、ローカルモデルに考えられる理由を1回だけ尋ね、回答を推測としてジョブのエラーとログに記録します。問い合わせは20秒で打ち切り、失敗しても分析は失敗状態になります。問い合わせには記事のタイトルと本文の先頭2,000文字を送り、回答には記事の内容が含まれる場合があります。

Indexの「既読を隠す」が有効な場合、別の記事へ移ると直前の記事が既読になり、Indexから外れます。最後の記事では`j`を押すと既読になります。設定はブラウザーに保存されます。既読記事も含めて探す場合はチェックを外します。本文をスクロールしただけでは既読になりません。

「すべての記事」の「対象外を一括既読」では、処理が完了した未読記事のうち、「読むべきかも？」「気になった」「保存済み」「あとで読む」に該当しない記事を一括で既読にできます。確認画面で実行すると、検索や情報源の選択に関係なく全記事が対象になります。準備中や取得・分析に失敗した記事は対象に含まれません。「読むべきかも？」は実行時に保存されている推薦結果と現在の設定で判定します。

記事ペインでは、二つの読み方を選べます。

- 「保存済み全文を読む」または`Space`で、収集済み本文をアプリ内に表示
- 「元の記事を開く」または`o`で、公開元を新しいタブに表示
- 「はてブのコメント」または`h`で、はてなブックマークの記事ページを新しいタブに表示

保存済み本文はオフラインでも読めます。公開元を開く場合はネットワーク接続が必要です。

### あとで原文を確認する

通常のIndexで`b`を押すと、選択中の記事を「あとで読む」へ追加して既読にし、次の記事へ進みます。「保存済み」は本文や記事を手元に残す分類で、「あとで読む」は公開元を後から確認するための一時的な一覧です。二つの状態は独立しています。

左側の「あとで読む」では、記事タイトルが公開元への通常のリンクになります。タイトルを⌘クリックすると、バックグラウンドタブで開くかどうかを含め、ブラウザの通常のリンク操作として扱われます。

各記事のチェックボックスは削除対象の選択です。既定ではすべてチェック済みで、「選択を一括削除」を押すと、チェックした記事だけを「あとで読む」から削除します。既読、保存済み、「気になった」の状態は変更しません。

「あとで読む」では`j`で現在の記事を一覧から除外して次へ進みます。`k`で戻る場合、移動前の記事は一覧から除外しません。`o`はほかのIndexと同じく、現在の記事だけを新しいタブで開きます。

タブを前面と背景のどちらで開くかは、ブラウザの設定と修飾キー操作に従います。Newzsnacから複数タブを一括生成する機能はありません。

## 記事についてローカルAIに聞く

記事ペイン下部の「この記事について聞く」から、選択中の記事についてLM Studioへ質問できます。タイトル、URL、要約、保存済み本文、同じ記事の過去の問答が文脈としてローカルLLMへ渡されます。質問と回答は記事ごとにSQLiteへ保存され、記事へ戻ったときに復元されます。

「別のAI Chatへの引き継ぎ文」は、記事URL、要約、問答履歴をプレーンテキストへまとめます。内容を画面で確認してコピーし、利用するAI Chatへ自分で貼り付けます。Newzsnacが外部AIサービスへ問答を自動送信することはありません。

LM Studioが停止している場合は問答欄にエラーが表示されますが、Index、保存済み本文、原文を開く操作は利用できます。

## 主な設定

プロジェクト直下の`.env`を起動時に自動で読み込みます。ファイルはGitの管理対象外です。設定の優先順位は、`config.ts`の初期値、`.env`、起動時の環境変数の順で、後にある値が優先されます。`.env`がない場合は初期値と環境変数だけで動作します。

```dotenv
NEWSZNAC_DATABASE_PATH=data/newzsnac.sqlite
NEWSZNAC_PID_PATH=data/newzsnac.pid
NEWSZNAC_LM_STUDIO_URL=http://127.0.0.1:1234/v1
NEWSZNAC_LM_STUDIO_MODEL=qwen/qwen3.8-27b
NEWSZNAC_LM_STUDIO_REASONING_EFFORT=medium
NEWSZNAC_ANALYSIS_TELEMETRY_ENABLED=false
NEWSZNAC_LOG_LEVEL=info
NEWSZNAC_ANALYSIS_MAX_CHARACTERS=12000
NEWSZNAC_EMBEDDING_MODEL=text-embedding-nomic-embed-text-v1.5
```

| 環境変数 | 初期値 | 用途 |
| --- | --- | --- |
| `NEWSZNAC_DATABASE_PATH` | `data/newzsnac.sqlite` | SQLiteファイル |
| `NEWSZNAC_PID_PATH` | `data/newzsnac.pid` | `mise run start`で起動した親プロセスの実行記録。`mise run stop`も同じ値を使用 |
| `NEWSZNAC_PORT` | `4317` | Web画面のポート |
| `NEWSZNAC_HOST` | `127.0.0.1` | Web画面の待受先。LAN公開時は `0.0.0.0` |
| `NEWSZNAC_LM_STUDIO_URL` | `http://127.0.0.1:1234/v1` | LM StudioのOpenAI互換API |
| `NEWSZNAC_LLM_KEYCHAIN_ENABLED` | `false` | macOS KeychainのAPIキーでローカルLLMを認証するか |
| `NEWSZNAC_LM_STUDIO_MODEL` | `qwen` | 分析、翻訳、記事問答に使うモデルID |
| `NEWSZNAC_LM_STUDIO_REASONING_EFFORT` | `medium` | 記事分析、全文翻訳、記事問答の推論量。`none`、`low`、`medium`、`high` |
| `NEWSZNAC_ANALYSIS_TELEMETRY_ENABLED` | `false` | 記事分析の利用量を標準出力へ記録するか。`true`または`false` |
| `NEWSZNAC_LOG_LEVEL` | `info` | 最小ログレベル。`debug`、`info`、`warn`、`error` |
| `NEWSZNAC_ANALYSIS_MAX_CHARACTERS` | `12000` | 分析時にLM Studioへ渡す記事本文の最大文字数。超過時は冒頭と末尾を保持 |
| `NEWSZNAC_CHAT_CONTEXT_MAX_CHARACTERS` | `24000` | 記事問答でLM Studioへ渡す文脈の最大文字数 |
| `NEWSZNAC_EMBEDDING_MODEL` | 未設定 | 記事ベクトルに使うLM Studioの埋め込みモデルID |
| `NEWSZNAC_EMBEDDING_MAX_CHARACTERS` | `12000` | 埋め込み入力へ含める最大文字数 |
| `NEWSZNAC_EMBEDDING_INPUT_VERSION` | `embedding-v1` | 埋め込み入力形式の版。変更すると再生成 |
| `NEWSZNAC_RECOMMENDATION_SIMILARITY_THRESHOLD` | `0.86` | 「読むべきかも？」に表示する最低類似度 |
| `NEWSZNAC_ANALYSIS_PROMPT_VERSION` | `analysis-v2` | 分析結果のプロンプト版 |
| `NEWSZNAC_TRANSLATION_PROMPT_VERSION` | `translate-v1` | 翻訳結果のプロンプト版 |

`NEWSZNAC_LM_STUDIO_REASONING_EFFORT`はLM Studioのモデルロード設定ではなく、Newzsnacが記事分析、全文翻訳、記事問答の各リクエストへ指定する値です。記事分析の最大出力は8,096トークンです。

`NEWSZNAC_ANALYSIS_TELEMETRY_ENABLED=true`かつ`NEWSZNAC_LOG_LEVEL=debug`にすると、分析ワーカーは終了理由、入力・出力・推論トークン数、最終回答の文字数、処理時間、検証結果を1分析につき一行の`analysis.telemetry`ログとして標準出力へ記録します。既定では出力しません。ログに記事タイトル、URL、本文、生成内容は含みません。ロード中のモデルが選択したreasoning effortに対応していない場合は、LM Studioから返されたエラーを表示またはジョブへ記録します。

Web、収集、分析を個別に起動する場合は、次のコマンドを使います。

```sh
mise run server
mise run worker:collection -- --watch
mise run worker:analysis -- --watch
```

CLIとOpenClawからの操作は [docs/openclaw.md](docs/openclaw.md)、SQLiteのバックアップは [docs/backup.md](docs/backup.md) を参照してください。

## 開発とOpenSpec

このプロジェクトでは、機能の提案、設計、仕様、実装タスクの管理に[OpenSpec](https://github.com/Fission-AI/OpenSpec)を使用しています。共有する設計資料は`openspec/`に保存し、Gitで追跡します。`.codex/skills/`はOpenSpec CLIがCodex向けに生成する連携ファイルのため、リポジトリでは追跡しません。

クローン後にOpenSpecとCodex向けの連携ファイルを用意する場合は、OpenSpec CLIをインストールして初期化します。

```sh
mise install
mise run spec:init
```

OpenSpec CLIを更新した後は、プロジェクト直下で次を実行すると連携ファイルを再生成できます。

```sh
mise run spec:update
```

OpenSpecの設計資料を含む現在の仕様は、次のコマンドで検証できます。

```sh
mise run spec:validate
```

## 検証

```sh
mise run test
mise run spec:validate
```
