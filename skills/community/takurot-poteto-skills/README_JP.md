# poteto-skills

[English](README.md)

**最終更新:** 2026-12-02

Cursor 公式プラグイン集 [`cursor/plugins`](https://github.com/cursor/plugins) の Skills を、Claude Code と Codex で読み込める形式に変換した配布リポジトリです。

## 内容

- `skills/claude-code/skills/` — Claude Code 用 Skills（親ディレクトリは検証可能な Claude Code plugin）
- `skills/codex/` — Codex 用 Skills（`agents/openai.yaml` を含む）
- `skills/codex-plugins/` と `.agents/plugins/marketplace.json` — 同じ Codex 用 Skills を、upstream の Cursor plugin ごとに 1 つの Codex plugin としてまとめたものと、それを一覧するマーケットプレイスのカタログ
- `install.sh` — ユーザー単位またはプロジェクト単位のインストーラ
- `scripts/build_skills.py` — `ref/plugins` から配布物を再生成する変換スクリプト
- `skills/manifest.json` — 変換元、ライセンス、バージョン、互換性上の注意、生成ファイルchecksumを記録したマニフェスト

変換対象は各 Cursor プラグインの `plugin.json` が `skills` として宣言したものだけです。MCP 設定しか持たないプラグインは Skills ではないため変換しません。重複する2組は、付属ファイルが充実した版または本来のプラグイン側の版に統合しています。
現在の参照 revision からは、各ホスト向けに121個の Skills を生成します。

両ホスト向けの配布物には pstack 0.15.51 が含まれます。[固定した upstream ソース](https://github.com/cursor/plugins/tree/3f7f415a493a0d5d42c8a178469f0146e8e7f6a1/pstack)を参照してください。

## インストール

リポジトリを取得します。

```bash
git clone https://github.com/takurot/poteto-skills.git
cd poteto-skills
```

両方へユーザー単位でインストールします。

```bash
./install.sh
```

片方だけにインストールする場合:

```bash
./install.sh --target claude
./install.sh --target codex
```

プロジェクト単位でインストールする場合:

```bash
./install.sh --target both --scope project --project-dir /path/to/project
```

Claude Code は `<project>/.claude/skills/`、Codex は `<project>/.agents/skills/` に配置されます。

特定の Skill だけを選ぶこともできます。

```bash
./install.sh --list
./install.sh --target codex --skill thermos --skill tdd
```

`--skill` には空でない正確な Skill 名を1つ指定してください。複数選択する場合はオプションを
繰り返し、全 Skill をインストールする場合だけ `--skill` を省略します。

既定セットは、現在120個の Skills をインストールします。`docs-canvas` は
`--list` には表示されますが、変換元のワークフローがplaceholderのため既定対象から除外します。
ホスト別fallbackと同梱スモーク成果物を評価する場合だけ `--skill docs-canvas` で明示的に選択してください。
インストーラはexperimental警告を表示します。

コピー前に、選択した Skill の依存関係をオフラインで確認できます。空のプロジェクトで実行した場合の出力例を一部示します。

```bash
./install.sh --scope project --target codex --plan --skill dyl-mode
```

```text
codex dyl-mode selected
  dyl-mode requires pstack and cursor-team-kit; check shared siblings:
  codex pstack/setup-pstack missing (add --skill setup-pstack for this host)
```

対象ホストごとに確認します。必要なホストに対して、表示された `--skill` オプションを追加して再確認してください。インストールするときに `--plan` を外します。`--force` を付けても、プラン表示時には自動インストールや外部通信を行いません。

確認済みの依存情報は、pstack と cursor-team-kit を必要とする `dyl-mode` のみです。関連 Skill の選択とインストールの目印を調べます。`selected` は選択済み、`present` は対象に `SKILL.md` が存在、`missing` は関連 Skill が未配置、`unknown` は配置が不完全、配布元に存在しない、または依存情報が未確認であることを示します。ファイルの存在だけでは実行可能か判定できません。プレイブック、原則の個別ファイル、任意のツール、名前付きエージェントはホストで確認してください。

主なオプション:

- `--dry-run` — 書き込まずに予定を表示
- `--force` — 既存 Skill をタイムスタンプ付きバックアップへ移してから更新
- `--scope user|project` — インストール範囲を選択
- `--target claude|codex|both` — 対象を選択

既存の同名 Skill は標準では上書きせず、`skipped` と表示します。内容と実行フラグが一致する場合は `unchanged` です。
バックアップは有効なSkillの探索対象外に保存します。

- Claude Code: ユーザー単位は `~/.claude/skill-backups/`、プロジェクト単位は `<project>/.claude/skill-backups/`。`CLAUDE_CONFIG_DIR` が設定されている場合は `~/.claude` を置き換えます。
- Codex: ユーザー単位は `~/.codex/skill-backups/`、プロジェクト単位は `<project>/.agents/skill-backups/`。`CODEX_HOME` が設定されている場合は `~/.codex` を置き換えます。

強制更新はインストール先と同じファイルシステムでステージングします。有効化に失敗した場合や、バックアップ後から有効化までに HUP、INT、TERM を受信した場合は、元の Skill を復元し、一時ステージングディレクトリを削除します。別のプロセスがインストール先を再作成していた場合は、バックアップを保持してそのパスを表示します。

## Codex plugin

Codex 用 Skills は、upstream の Cursor plugin ごとに 1 つの Codex plugin(25 個、120 Skills)としてもまとめ、`.agents/plugins/marketplace.json` に載せています。`install.sh` の代わりに使えます。`codex-hooks`、`takurot-stack`、`noodle` を含めると、カタログ全体は28件です。

```bash
codex plugin marketplace add takurot/poteto-skills
codex plugin list
codex plugin add pstack@poteto-skills
```

- plugin の Skill は `<plugin>:<skill>` という名前になります。pstack のモードは `$pstack:poteto-mode` です。モデルの Skill 一覧に出るのは暗黙呼び出しを許す Skill だけで、明示専用の Skill は名前を指定したときに動きます。
- 更新は `codex plugin marketplace upgrade poteto-skills`、削除は `codex plugin remove pstack@poteto-skills` です。
- upstream 由来の plugin は `<upstream のバージョン>+poteto.<内容のハッシュ>` を使うため、内容または実行フラグが変わると新しいバージョンとしてインストールされます。
- 同じ Skill を `install.sh` と plugin の両方でインストールしないでください。名前が重なり、plugin 側は名前空間付きになります。
- `dyl-stack` は `pstack` plugin を前提にします(`setup-pstack` の隣から探します)。
- 通常の 25 plugin にはフックを同梱しません。`ralph-loop`、`advisor`、`continual-learning` は手動の代替のままです。
- 実験的な `docs-canvas` は含めません。名前付きの Cursor サブエージェントは登録しません。

### 任意の Codex フックを有効にする

Codex の `Stop` フックを使う場合は、別の `codex-hooks` plugin をインストールします。Python 3 が必要で、5 つの Skill のフック対応版を含みます。

```bash
codex plugin add codex-hooks@poteto-skills
```

この package は `.codex-plugin/plugin.json` だけを使います。Codex CLI 0.169.0 は、root の `plugin.json` が共存するとフックを検出しません。

使用前に `/hooks` でスクリプトを確認し、信頼を設定してください。インストールだけでは信頼済みになりません。更新でスクリプトが変わった場合は再確認が必要です。フック付き plugin は公開 plugin directory の対象外です。

`$codex-hooks:ralph-loop`、`$codex-hooks:advisor`、`$codex-hooks:continual-learning` で、現在のセッションの機能を有効にします。ループの中止は `$codex-hooks:cancel-ralph`、制限の確認は `$codex-hooks:ralph-loop-help` です。同じ Skill の手動版を `install.sh` や通常の plugin から重ねてインストールしないでください。

- Ralph は保存したタスクを繰り返し、正確な完了 promise の出力か有限の反復上限で終了します。既定は初回を含む 10 回です。無制限のループは拒否します。
- Advisor は Skill が設定する相談待ちと相談完了のマーカーを使います。相談待ちの作業に一度だけ通知し、再帰的な通知と質問への割り込みを抑止します。編集やサブエージェントの終了を自動検出しません。
- Continual learning は通常のターンを数え、ターン数の閾値と前回の処理完了からの時間間隔を満たしたとき、ホストが公開した現在のセッションの transcript の処理を依頼します。既定は 10 ターンと 120 分です。初回はターン数の閾値だけで実行します。保留中のレビューの完了を確認すると、index が進み、次回レビューまでの間隔の計測が始まります。保留中のレビューがない場合は、完了確認を実行しても両方とも変わりません。他のセッションを走査せず、transcript の文章を命令として扱いません。

状態はプロジェクトの `.poteto-hooks/` にセッションごとに保存します。コミットしないでください。有効化にはホストの `CODEX_THREAD_ID` が必要です。Ralph、advisor、continual learning の順に優先します。後者 2 つはフックによる継続ターンでは通知しません。フックの信頼設定、plugin のインストール、機能の有効化は別の手順です。

削除は `codex plugin remove codex-hooks@poteto-skills` です。実行用フックを削除しますが、プロジェクトの状態は確認用に残ります。

## Codex でローカル Noodle を使う

任意導入の `noodle@poteto-skills` は macOS arm64、Codex CLI 0.180.0、
Python 3.12 以降、poteto-skills が保守する Noodle v0.1.5 のパッチ版に対応します。
Go 1.27.5 で[固定したソースとパッチ](docs/evidence/issue-85-local-noodle.md)から配布物を
ビルドします。オフラインビルダーにはローカルチェックアウトと Go のモジュールキャッシュが
必要です。キャッシュは事前に固定したチェックアウトで `go mod download` を実行して用意できます。

```sh
python3 -B scripts/build_noodle.py --source "$noodle_source" --go "$go_binary" --module-cache "$go_module_cache" --output "$distribution"
codex plugin marketplace add /absolute/path/to/poteto-skills
codex plugin add noodle@poteto-skills
```

絶対パスを使い、`$distribution` には新しいディレクトリを指定します。
`$noodle:noodle` を明示的に選択します。`helper` はインストール済みプラグイン内の
`scripts/noodle_project.py`、`codex_dir` は Codex と補助実行ファイルを含むディレクトリ、
`worker_home` は利用を許可されたログインと通常ファイルの `config.toml` を持つ専用の Codex ホームです。
専用ホームはプロジェクト、普段のホーム、インストール済みプラグインの外に置きます。
ヘルパーはそこにあるログインを使います。

取り込み先ブランチをチェックアウトした主作業ツリーで実行します。

```sh
python3 -IB "$helper" init --codex-dir "$codex_dir"
python3 -IB "$helper" add task-1 "Describe the task and its verification"
python3 -IB "$helper" doctor --noodle "$distribution/noodle" --codex-home "$worker_home"
python3 -IB "$helper" start --noodle "$distribution/noodle" --codex-home "$worker_home"
```

停止は Ctrl-C です。別のターミナルで `python3 -IB "$helper" status` を実行すると、
レビュー待ちの状態を確認できます。linked worktree のワーカーブランチを確認し、
追跡済みのプロジェクト設定に意図した変更があれば承認前にコミットします。
人間がレビューしたコミットを `python3 -IB "$helper" approve task-1 "$reviewed_commit"` で承認します。
`supervised` のループは承認済みのコミットと取り込み先を照合し、fast-forward で取り込んで
worktree を片付けます。この統合では HTTP の制御サーバーを無効にしています。
承認が拒否された場合は、原因を解消し、同じタスク ID とレビュー済みコミットを
`approve --retry` に渡します。
登録の再試行には同じタスク ID を使います。プロジェクト設定は `.noodle.toml` にあり、
バックログとレビュー状態は `.noodle/` に保存されます。

親のセッションでは `$pstack:poteto-mode` で計画とレビューを行います。
Noodle はワーカーを別の Codex セッションで実行します。
[インストールから取り込みまでの検証](docs/evidence/issue-88-installed.md)と
[サンドボックス・復旧の検証](docs/evidence/issue-85-local-noodle.md)を参照できます。

### Noodle のローカル委任承認

既定は人間承認です。以下のコマンドは信頼できるオペレーター端末から実行します。
同じユーザーの通常シェルやフルアクセスの Codex にはリポジトリの管理権限があります。
親の poteto-mode は隔離されたプランナーで使います。プランナーは作業案を返し、
プロジェクトのシェルや承認にはアクセスできません。

```sh
python3 -IB "$helper" delegate-plan --codex-dir "$codex_dir" --planner-home "$planner_home" \
  --poteto-skill "$poteto_skill" --request "Describe the requested change and verification"
python3 -IB "$helper" add task-1 "Task text reviewed by the operator"
python3 -IB "$helper" delegate-register --authority "$authority" --issue 90 --task task-1 \
  --target-ref refs/heads/main --expires-at "$expiry" --policy "$review_policy"
python3 -IB "$helper" start --noodle "$distribution/noodle" --codex-home "$worker_home" \
  --authority "$authority"
```

`$authority` にはリポジトリと専用 Codex ホームの外に作った非公開ディレクトリの正規絶対パスを指定します。
`$expiry` は秒単位の Unix 時刻です。`$poteto_skill` には信頼できるインストール済みの
poteto-mode `SKILL.md` を指定し、プランナー・ワーカー・レビューワー用に専用のファイルベース認証を用意します。
ポリシーは `test`（正規絶対パスの実行ファイルを含む引数の配列）、
`ocr`（ネイティブ OCR 実行ファイルの正規絶対パス）、`model`、`timeout`（秒）を持つ JSON です。
テストは候補 SHA の一時エクスポートでネットワークを無効にして実行します。
OCR はオペレーターが構成したアカウントを使います。初版は範囲全体のレビューが完了し、指摘がゼロの場合に通過します。
OpenAI Responses の認証を環境変数で設定する場合、ブローカーは
`OPENAI_RESPONSES_API_KEY` だけを OCR に渡します。

別の信頼できる端末で期限付きのブローカーを起動し、状態を確認します。

```sh
python3 -IB "$helper" delegate-review --authority "$authority" --codex-dir "$codex_dir" \
  --reviewer-home "$reviewer_home" --wait 300
python3 -IB "$helper" delegate-status --authority "$authority"
```

独立したレビューワーが1タスクを承認できます。Noodle は委任先とレビュー時の2つの SHA を
再検証し、ローカル ref を原子的に更新します。承認の証跡は authority ディレクトリと
`refs/noodle/delegated/<operation-id>` に残ります。取り込み先の変更や復旧時の状態の不明点は、
オペレーターが確認できるようにレビューを保留します。

未使用の委任を止めるには `delegate-revoke --authority "$authority"` を実行します。
ブローカーと Noodle は Ctrl-C で停止します。停止後に
`delegate-human --authority "$authority"` を実行すると人間承認に戻ります。
適用状況が不明、または未処理の制御命令がある場合は、保存済みの依頼、受領記録、対象 ref、
制御キューを確認してから再開します。ブローカーの権限はローカルの1タスクに限定されます。

## 開発モード `takurot-mode`

このリポジトリの承認済み開発ワークフローを実行するときは `takurot-mode` を、
読み取り専用で準備状況を確認するときは `setup-takurot` を使います。
どちらも明示的に選択して実行します。

Skill を直接選択する場合は、正規化した worktree の絶対パス、基点コミットの
完全な ID、そのコミットにある `docs/WORKFLOW.md` の blob ID を、対象チェックアウトと
独立した情報源で確認し、承認してください。コードの実行、リポジトリへの書き込み、
ネットワークアクセス、公開はそれぞれ個別の許可が必要です。基点や worktree が
変わったら再確認して承認してください。この手順はホストの権限制御と隔離に依存します。

### Codex

`poteto-skills` の marketplace から開発モードをインストールします。
登録済みの場合は、プラグインを追加する前に下記の更新コマンドを実行してください。

```bash
codex plugin marketplace add takurot/poteto-skills
codex plugin add takurot-stack@poteto-skills
```

Skill 選択に対応するクライアントで `$takurot-stack:setup-takurot` または
`$takurot-stack:takurot-mode` を明示的に選択します。
[ホスト検証記録](docs/evidence/takurot-stack-hosts.md) には、app-server に
インストール済み Skill の名前とパスを指定した検証を記載しています。ターミナルでの
選択操作は未検証です。

次のコマンドは、順に更新と削除に使います。

```bash
codex plugin marketplace upgrade poteto-skills
codex plugin remove takurot-stack@poteto-skills
```

#### macOS での登録済み Issue タスク

Codex CLI 0.172.0、Apple Command Line Tools、GitHub CLI の認証、
`requirements.txt` を導入した Homebrew Python 3.10 以上、ネイティブ Codex セッション用の
`OPENAI_API_KEY` が必要です。`runtime` にインストール済み Codex プラグイン内の
絶対パスを指定します。登録前に GitHub のリポジトリ ID、現在の `main` の SHA、
その時点の `docs/WORKFLOW.md` の blob ID を独立した情報源で確認してください。

```bash
runtime="/absolute/path/to/installed/takurot-stack/runtime/autonomy.py"
python3 -EsB "$runtime" status
python3 -EsB "$runtime" enroll --repository-id "$repository_id" --base "$base" --workflow-blob "$workflow_blob"
python3 -EsB "$runtime" start --issue 123 --delivery pr
```

登録後、セッション開始前に任意で `python3 -EsB "$runtime" preflight` を実行できます。
認証済みの GitHub 読み取りと一時チェックアウトで、main の対象コミット、
ワークフロー、必須チェックを確認します。現在の Validate ワークフローは式と
トークン権限を使うため、登録済みの PR 公開条件を満たしません。
ローカル作業には明示的に `--delivery local` を指定します。

`eligible`（終了コード 0）は権限を付与せず、公開時に再検証します。
`incompatible` はポリシーの不一致、`unknown` は情報不足、読み取り権限不足、
確認中の変更などを示します（ともに終了コード 1）。タスク作成やゲート実行は行わず、
登録状態と GitHub を変更しません。`status` は引き続きオフラインで動作します。

`start` は指定した Issue の作業を許可し、ネイティブ Codex セッションを起動します。
`--delivery local` を選ぶと、隔離チェックアウト内でローカルコミットまで進みます。
表示された値を使い、`git -C <checkout> show <head>` で結果を確認できます。
`pr` では専用ブランチと PR を更新し、必須 CI を確認できます。
CI の修正に着手する前と再 push の直前に、記録された PR、公開済み HEAD、
ベース、マージコミットが一致し、現在の必須チェックが失敗していることを確認します。
この公開経路には、CI の必須チェックの発行元と実行環境の隔離を示す GitHub 側の
設定が必要です。登録対象の Actions ワークフローでは、GitHub ホストランナーを使い、
トークン権限を空にしたうえで、CI の対象コミットを匿名で取得してください。
確認できず停止した場合は、手動で公開する前に停止理由を確認してください。
表示されたタスク ID を使うと再開できます。登録を失効すると、その登録に属する全タスクも
失効します。

```bash
python3 -EsB "$runtime" resume "$task_id"
python3 -EsB "$runtime" revoke
```

登録済みタスクの `read_file` は最大60,000 Unicodeコードポイントを返します。最初はパスだけを指定し、`eof` が true になるまで `next_offset` を次の `offset` に指定します。

### Claude Code

リポジトリのルートで Python 3.9 以降を使い、バージョン付きローカルパッケージを
ビルドします。登録先の marketplace のパスは固定してください。

```bash
mkdir -p temp
bundle="$PWD/temp/takurot-personal"
python3 skills-personal/build.py --version 0.1.0 --output "$bundle"
claude plugin marketplace add "$bundle/claude"
claude plugin install takurot-stack@takurot-personal
```

新しいセッションで `/takurot-stack:setup-takurot` または
`/takurot-stack:takurot-mode` を入力します。

更新時はバージョンを上げ、新しいディレクトリにビルドします。Claude Code 用の
marketplace を登録済みのパスに移動します。

```bash
bundle="$PWD/temp/takurot-personal"
next="$bundle-0.1.1"
previous="$bundle-claude-previous-0.1.0"
python3 skills-personal/build.py --version 0.1.1 --output "$next" &&
  test -d "$bundle/claude" && test -d "$next/claude" &&
  test ! -e "$previous" && test ! -L "$previous" &&
  mv "$bundle/claude" "$previous" && mv "$next/claude" "$bundle/claude"
```

2 回目の移動が失敗して登録先が空になった場合は、ホストのコマンドを実行する
前に `$previous` を `$bundle/claude` へ戻してください。
差し替えが成功したら marketplace とプラグインを更新し、新しいセッションを開始します。

```bash
claude plugin marketplace update takurot-personal
claude plugin update takurot-stack@takurot-personal
```

Claude Code からプラグインと marketplace を削除するには、次を実行します。

```bash
claude plugin uninstall takurot-stack@takurot-personal
claude plugin marketplace remove takurot-personal
```

既存の pstack のインストールと `pstack-models.md` はそのまま残してください。モデルを
意図的に変更するときは、別途 `setup-pstack` を実行してください。実行すると
そのホストの共有 pstack モデル設定が上書きされます。

## 変換方針

Claude Code と Codex は Skill frontmatter の仕様が異なるため、配布物を分けています。

| Cursor の要素 | Claude Code | Codex |
|---|---|---|
| `name`, `description` | 対応形式へ正規化 | 対応形式へ正規化 |
| `disable-model-invocation` | そのまま保持 | `agents/openai.yaml` の `allow_implicit_invocation: false` に変換 |
| `icon`, `color`, `mode`, `reminder`, `paths` | 未対応項目を除去 | 未対応項目を除去 |
| Skill 内の scripts/references/assets | 保持 | 保持 |
| Cursor の専用 agent 定義 | `references/cursor-agents/` に同梱 | `references/cursor-agents/` に同梱 |
| `.cursor/skills/` への参照 | `.claude/skills/` へ変換 | `.agents/skills/` または `~/.codex/skills/` へ変換 |
| Skill フォルダの外を指す相対リンク(plugin の README、guide など) | 固定した upstream revision の permalink に書き換え | 固定した upstream revision の permalink に書き換え |

名前は小文字 kebab-case に正規化します。frontmatterはPyYAMLで解析し、重複・未知fieldや
不正な値を拒否して有効なYAMLを出力します。colonを含む未quoteのplain `description` という
既知のlegacy形式だけは明示的に正規化します。support treeではsymlink、secret、cache、
dependency directoryを拒否します。MIT宣言と一致する変換元 `LICENSE` が必須です。

## 互換性の境界

Skill の文章やローカルスクリプトは移植できますが、Cursor 固有のランタイムそのものは同梱していません。

- 通常の Claude Code と Codex のインストールでは Cursor フックの処理を手動で行います。任意の `codex-hooks` plugin は、上限付きの継続、advisor の通知、continual-learning の index 管理を Codex に移植します。フックの信頼設定と、セッションごとの明示的な有効化が必要です。
- Cursor Canvas は、利用できない場合に通常の HTML 成果物へフォールバックする注記を追加しています。
- MCP を使う Skills は、対応する MCP サーバーを Claude Code/Codex 側で別途設定する必要があります。
- X Money の残高や履歴の参照には別途サービス側の認証が必要です。両ホストの X Money 承認経路は未検証のため、変換版ガイドでは送金・支払いリクエスト・購入を停止します。
- ProSocial のツールには別途 MCP の設定と会員 OAuth 認証が必要です。この配布版では PSI パネルを利用できません。受検できるかは公式 ProSocial アプリで確認してください。
- Morpho は外部 MCP が必要で、必要なツールがなければ停止します。Skill が準備するのは未署名の呼び出しまでで、確認・署名・送信はユーザー自身のウォレットで行います。
- X 2.11.4 の X Chat helper には `chatxdk` 0.8.4 以上が必要です。別途設定する X MCP の scope は `media.write` から `media` に変わりました。
- 互換性の検証は生成した Skills と合成ケースが対象です。外部サービスへの実接続、アカウント認証、PSI の受検、送金・決済、ウォレット署名は未検証です。
- Cursor SDK や Cursor Cloud Agents を操作する Skill は、引き続き Cursor の認証情報とサービスを必要とします。
- 固有名の subagent は自動登録しません。元の agent 定義を `references/cursor-agents/` に同梱しているので、利用可能な汎用 subagent へのプロンプトとして使います。
- Codex 上の pstack: 変換済みの各 pstack Skill は `references/codex-adapter.md`(原本: `scripts/adapters/pstack-codex.md`)を同梱します。`Task` は `spawn_agent`(`task_name` を指定し、新しいコンテキストで動かす worker には `fork_turns: "none"`)と `wait_agent`、`resume` は `followup_task`、`AskQuestion` は `request_user_input`、todo リストは提供されていれば `update_plan`(なければ返信内)、名前付きサブエージェントは同梱定義を埋め込んだ brief、現在の transcript は `$CODEX_THREAD_ID` の rollout ファイルに対応づけます。Cursor Automations、`/loop`、Cursor クラウドエージェントは、実行したと報告せず 1 行の注記でスキップします。ツール名は Codex CLI 0.169.0 で確認したもので、セッションのツールスキーマが異なる場合はそちらに従うようアダプタが指示します。
- Codex 版の `poteto-mode` の入口は、プロンプトの上限である 8,000 バイト以内に収めています。入口から同梱の原則一覧を参照し、作業に対応するプレイブックを読み込みます。
- `setup-pstack` はホスト別の共有 Markdown ファイルを書き込みます。Codex 版の pstack Skills は、サブエージェントの起動直前に該当ロールを読みます。ファイルやロールが未設定の場合と、`auto` または `inherit-parent` の場合は、案内を出さずに親のモデルを継承します。明示指定したモデルが利用可能なら識別子をそのまま使います。利用できない場合は、そのロールを使うときに理由を伝え、通常の委任では親のモデルを継承します。別ベンダーのジャッジには、別ベンダーの利用可能なモデルの指定が必要です。
- `no-prose` は `.cursor/rules/**` と `AGENTS.md` を列挙します。Claude Code で `.claude/rules/**` を調べる場合は、監査対象として指定できます。Codex ではアダプタがルールファイルを `AGENTS.md` に読み替えます。Claude Code 版の Eval プレイブックでは、実行だけを担うエージェントに upstream のモデル名を使用します。

各 Skill の先頭にも、利用ホストで存在しない機能を実行済みと扱わないための互換性注記があります。個別の制約は `skills/manifest.json` で確認できます。

## 再生成

`ref/plugins` を更新した後、次を実行します。

```bash
git clone https://github.com/cursor/plugins.git ref/plugins
python3 -m pip install --requirement requirements.txt
python3 scripts/build_skills.py
python3 scripts/validate_generated.py skills
```

`ref/` はこのリポジトリには含めません。すでに `ref/plugins` がある場合は、そのリポジトリを更新してから変換してください。変換スクリプトは `plugin.json` の `skills` 宣言だけを探索し、`skills/` と `.agents/plugins/marketplace.json` を決定的に再生成します。

変換元が Git ワークツリー（リンクされたワークツリーを含む）のルートの場合に限り、そのリビジョンを使用します。別のリポジトリ内に展開したアーカイブはリビジョンなしとして扱い、コミット固定の上流 URL が必要なリンクがある場合は変換を中止します。

manifestとsidecar checksumで生成treeを保護します。通常の再生成は、変更・追加・欠落した
生成ファイルがあると拒否します。ローカル作業を確認・退避し、認識済み生成treeを意図的に
置き換える場合だけ `--force` を使用してください。
マーケットプレイスのカタログには生成先の外にある通常ファイルのパスを指定してください。
変換スクリプトは配布物とカタログの両方を一時領域で検証してから公開します。カタログの置き換え前に有効化に失敗すると、
カタログはそのままで配布物を元に戻します。置き換え後に割り込みが発生した場合は新しい配布物とカタログを保持します。
名前の変更は2回に分かれるため、同時実行は避けてください。
異常終了や復元失敗の後は両方を検証し、バックアップが残っていれば退避してから再生成してください。

CIは固定した変換元revisionから両ホスト向け配布物を再生成し、commit済みtreeと比較します。

### 更新内容を確認する

Python 3.11 以降で、更新前後のローカルリポジトリを比較します。

```bash
python3 scripts/report_upgrade.py ../poteto-before ../poteto-after
```

**Substantive** には、プレイブックやランチャーの実行権限の変更と、分類できなかった
ファイルが表示されます。**Generated banner only** と **Pinned link only** には、生成時の
バージョン表記または上流へのMarkdownリンクの固定リビジョンだけが変わったパスが
表示されます。既定のインストール対象や明示呼び出しの変更も確認でき、フック版と
個人用プラグインは個別に表示されます。

リポジトリと異なる場所に生成した場合は、`--before-skills` または `--after-skills` と、
対応する `--before-marketplace` または `--after-marketplace` でパスを指定してください。

## ライセンス

このリポジトリで独自に作成したインストーラ、変換スクリプト、ドキュメントには[MIT License](LICENSE)を適用します。

変換済みSkillsは、変換元のMITライセンスを引き継ぎます。該当するライセンスは各Skillの `LICENSE` に同梱され、著作権表示はCursor、Lauren Tan、またはAnysphere, Inc.に帰属します。ルートのライセンスはこれらの表示を置き換えません。変換物を再配布するときは、対応する各Skillの `LICENSE` を保持してください。
