# 対戦メモ (pokememo)

ポケモンチャンピオンズ向けの、対戦メモ + ダメージ計算ツールです (非公式のファンメイド)。
ブラウザだけで動き、GitHub Pages に置けばスマホ・iPad・PC から同じ URL で使えます。

この README は利用者向けの案内と、**開発を引き継ぐ人 (AI 含む) 向けのシステム説明**を兼ねます。
後半の「引き継ぎ資料」がシステムの正本の入口です。計画・経緯は [CLEANUP_PLAN.md](CLEANUP_PLAN.md) /
[UX_PLAN.md](UX_PLAN.md) に、過去の検証記録はルートの `*_REVIEW.md` / `*_AUDIT.md` にあります
(いずれも日付時点の記録であり、現行仕様そのものではありません)。

## できること

- **構築**: 6体の持ち物・特性・性格・能力ポイント (SP) ・技を登録 (シングル / ダブル)。CSV 一括入力、ゲーム画面のスクショ読み取り (OCR) もある
- **見せ合い・選出**: 相手6体を入力すると、使用率からの推定型、選出ルール (3方式: 優先順位ルール / class方式 / 選出評価v3)、選出カバー表とメガ相性マトリクス、過去の似た並びの選出傾向、6×6 の相性表が出る
- **盤面**: 場のポケモン・HP・状態異常・ランク・メガシンカ・天候・フィールド・壁・設置技を入力して、いまの状況を再現
- **ターン記録**: 技・交代・メガシンカ・急所/外れなどを記録。ランク変化や天候、いかく等は自動で盤面に反映。**過去の入力を直すと、それ以降が自動で再計算される** (取り消し可)
- **ダメージ**: ダメージタブで与ダメージ (自分→相手) と被ダメージ (相手→自分) を左右に並べて表示。盤面では技を選ぶと対面への予測 (最小・最大) がその場に出る
- **素早さ**: スカーフ・おいかぜ・まひ・天候特性込みの比較、使用率から見た先手確率、行動順からの絞り込みと想定外の行動順への警告
- **予測・傾向**: 自分の対戦記録 (対面ごとの行動・初手・選出) と、使用率データ (技・持ち物・配分)。盤面パネル内の「傾向」タブで対面相手の技・交代傾向も見られる
- **統計**: 形式・構築・期間で絞り込み、相手ごとの勝敗・件数・行動傾向・最近の対戦を確認
- **保存・同期**: 端末内へ自動保存。GitHub Gist / アカウント (Firebase) / 自前サーバー の3方式で端末間共有

## 使用環境

- 利用: iOS / iPadOS Safari 15 以降、Chrome、Edge、Firefox の現行版。主対象は iPad 横向き (1180×820)
- 開発: Node.js 22 以降

## GitHub Pages で公開する

前提条件: GitHub アカウント。

1. GitHub で新しいリポジトリを作る (公開リポジトリ。名前は自由、例: `pokememo`)
2. このフォルダの中身をそのままリポジトリに入れる (ブラウザの「Add file → Upload files」でも可)
3. リポジトリの Settings → Pages → Build and deployment で、Source を **Deploy from a branch**、Branch を **main** / **/docs** にして Save
4. 数分後に `https://<ユーザー名>.github.io/<リポジトリ名>/` で開ける
5. スマホ・iPad では、共有メニューの「ホーム画面に追加」でアプリのように起動できる

git を使う場合:

```sh
git init
git add .
git commit -m "対戦メモ"
git branch -M main
git remote add origin https://github.com/<ユーザー名>/<リポジトリ名>.git
git push -u origin main
```

公開されるのは `docs/` の中身 (ビルド生成物) です。`src/` を変えたら `npm run build` して
`docs/` ごとコミットしてください (後述)。

## 端末間の同期

3方式あります。いずれも「レコード単位で `updatedAt` の新しい方を採用」するマージで、
同じ記録を2台で同時に編集すると、あとから保存したほうが残ります。

| 方式 | 保存先 | 設定場所 |
| --- | --- | --- |
| GitHub Gist | 自分の GitHub アカウントの非公開 Gist | 設定 → 端末間の同期 |
| アカウント (Firebase) | 自分専用の Firebase プロジェクト | 設定 → アカウント同期 |
| 自前サーバー | ラズパイ等で動かす `server/` の同期サーバー | 設定 → アカウント同期 |

### GitHub Gist 方式の手順

アプリの「設定 → 端末間の同期」に、scope を **gist** だけにした GitHub トークン (classic) を入れます。
各端末で同じトークンを入れると、同じデータになります。トークンはその端末のブラウザにだけ保存され、
同期データには含まれません。

注意点:

- リポジトリを公開にしても、対戦データはリポジトリには入りません (自分の非公開 Gist に入ります)
- 非公開 Gist は「URL を知っている人は見られる」仕組みです。メモに個人情報は書かないでください

### アカウント方式

Firebase (Google の無料枠) にデータを置き、メールアドレス + パスワードでログインした端末どうしで
リアルタイムに同期します。手順はアプリの設定画面内にあります。Firebase を使わず、
`server/` の同期サーバー (Node 製、Docker 同梱) を自宅のラズパイ等で動かす方式も選べます
(作り方は [server/README.md](server/README.md))。

## データの出どころと限界

- ダメージ計算式・ポケモン/技/持ち物/特性のデータ: [@smogon/calc](https://github.com/smogon/damage-calc) のチャンピオンズ用実装
- 習得技: [Pokémon Showdown](https://github.com/smogon/pokemon-showdown) のチャンピオンズ用データ
- 日本語名: [PokéAPI](https://github.com/PokeAPI/pokeapi) (一部の新特性・フォルム名は手入力: `scripts/names-ja-manual.json`)
- 使用率: Pokémon Showdown の月次集計 ([pkmn/smogon](https://github.com/pkmn/smogon) 経由)。ゲーム内ランクバトルとは母集団が違います
- ゲームのアップデートで仕様やポケモンが増えたときは、`@smogon/calc` を更新してデータを作り直す必要があります
- ターン記録の自動反映は主要な技・特性に限ります。HP の増減は手入力です

ポケモン・Pokémon は任天堂・クリーチャーズ・ゲームフリークの登録商標です。

---

# 引き継ぎ資料 (開発者・AI 向け)

## 技術スタックとビルド

- 言語: JavaScript (ESM、`"type": "module"`)。TypeScript は使っていない
- UI: **Preact** (JSX、自動ランタイム)。状態管理は自前の `src/store.js`
- ダメージ計算: **@smogon/calc** のチャンピオンズ用実装 (`Generations.get(0)`)
- ビルド: **esbuild**。`scripts/build.mjs` が `src/main.jsx` をバンドルして `docs/app.js`、
  `src/styles.css` を `docs/app.css` に出力する。Firebase 用の部品は `docs/cloud.js` に分離し、
  使うときだけ読み込む。OCR (tesseract.js) の部品も `docs/ocr/` に置いて遅延読み込み
- 配信: GitHub Pages が `main` ブランチの `/docs` をそのまま配信する。**`docs/` は生成物なので
  直接編集しない**。ビルド時に `static/` の `__VERSION__` がコンテンツハッシュに置換される
- ビルドの前提: `docs/sprites/*.webp` が揃っていないとビルドがエラーで止まる
  (`scripts/build-sprites.mjs` で生成)

```sh
npm install
npm run build   # src/ → docs/
npm test        # 単体テスト
```

## ディレクトリ構成

### `src/engine/` — UI から独立した純粋ロジック (テストはここを直接叩く)

| ファイル | 役割 |
| --- | --- |
| `battle.js` | 対戦データの生成 (`newBattle` / `newTeam` / `newBuild` / `newOpp`) と盤面状態の遷移 (天候・フィールド・HP・登場時特性など)。定数の正本もここ: `WEATHER_ABILITY` / `TERRAIN_ABILITY`、`STAT_JA_FULL` (能力の正式名)、`NO_INTIMIDATE` (いかく自体を無効化する特性)、`PIVOT_MOVES`、`UNDO_DEPTH` (=6、取り消し用スナップショットを残すターン数) |
| `flow.js` | 時系列入力の中核 (約1,950行)。`addAct` (行動の追加)、`addEvent` (その他の出来事)、`endTurn` / `finishTurn` (ターン終了処理と素早さ絞り込み・行動順警告)、`replay` (再生)、`deleteActs`、`convertLegacyBattle` (旧形式の変換)、PP 残数 (`ppLeft`) など |
| `board.js` | 盤面状態から「いま知りたい情報」を計算する。`boardContext` (計算用コンテキスト)、`attackTable` (ダメージ全体表の基盤)、`speedTable` / `speedLine`。`NO_INTIMIDATE_DROP` は battle.js の `NO_INTIMIDATE` とは意味が違う別物 (いかくで本人のこうげきが下がらない特性。ミラーアーマーを含む) |
| `calc.js` | @smogon/calc への変換層。`toCalcPokemon` / `toCalcField`、`calcDamage`、`finalSpeed`、`turnOrder`。天候名の正本 `WEATHER_JA` と UI 用選択肢 `WEATHERS` / `TERRAINS` (フィールドは短縮形: エレキ等) もここ |
| `dex.js` | `src/generated/dex.json` へのアクセス層。能力値計算 (チャンピオンズ式: HP = 種族値+75+SP、他は (種族値+20+SP)×性格補正)、SP は1能力32まで・合計66。`STAT_JA` は短縮ラベル配列 `['H','A','B','C','D','S']` (battle.js の `STAT_JA_FULL` とは別物)。検索 (かな/英語を区別しない)、メガ・フォルムの解決 |
| `assume.js` | 相手の見えていない情報 (型・持ち物・特性・素早さ候補) を使用率から推定する。`oppView`、`speedOutlook`、素早さ候補の符号化 (性格補正×SP の99通り) |
| `infer.js` | 行動順の観測から相手の素早さ (補正×SP、スカーフ有無) を絞り込む。`inferSpeeds` / `commitTurnInfer` |
| `infer-dmg.js` | 実ダメージから相手の能力 Pt と性格補正を絞り込む (結果は候補マスク `statOk` / `speOk` として相手に保存) |
| `infer-hp-effects.js` | 行動前後の実測 HP から能力値を逆算する |
| `estimate.js` | 絞り込み結果の要約。`estimateStats` (能力ごとの範囲)、`bulkScenarioSpreads` の前提になる配分例、`inferenceChips` (型推定チップの文言化) |
| `damage-range.js` | ダメージの外側の範囲 (最小側・最大側) を求める。シナリオ定義の正本 (後述) |
| `team-damage.js` | 範囲と現在 HP から確定数を出す小物 (`koVsCurrentHp`) |
| `spread-domains.js` | HP×防御/特防の相関と SP 合計66を同時に満たす配分領域の表現 |
| `predict.js` | 自分の対戦記録の集計 (選出率・初手率・対面ごとの行動傾向・戦績)。実戦のみを数える `realBattles` (仮想盤面 `kind: 'sim'` と削除済みを除外) |
| `tendency.js` | 盤面パネル内「傾向」タブ専用の集計 (集計ルールは後述) |
| `selection-coverage.js` | 選出カバー表 (`selectionCoverage`) とメガ相性マトリクス (`megaMatchups`)。計算は `attackTable` に任せる |
| `pickrule.js` | 選出ルール (条件式テキスト → 選出3体)。条件の書き方はファイル冒頭コメントが正本 |
| `class-pickrule.js` | class方式の選出ルール (CSV)。旧方式とは別保存で、条件式・名前解決だけ共用 |
| `selection-assessment.js` | 選出評価 v3 (役割・危険の静的評価)。仕様対応表は `docs/design/selection-v3.md` |
| `selection-comparison.js` | 選出方式3つ (`legacy` / `class` / `assessment`) の比較と、適用した方式・根拠の保存 |
| `teamdiag.js` | 構築診断 (タイプ相性の受け/攻め、穴埋めのおすすめ) |
| `team-csv.js` | 構築の CSV 読み書き |
| `log.js` | ログ表示の整形 (元の行動番号・時系列は保持し、各記録を訂正可能に) |
| `shot.js` | ゲームのチーム画面スクショからの構築読み取り (画像処理と名前照合。OCR 本体は呼び出し側が渡す) |
| `sprites.js` | ポケモン画像 (webp) の対応表へのアクセス |
| `usage-slim.js` | Smogon 使用率をアプリ用軽量形式に変換 (ビルド時とアプリ内更新の両方で使う) |

### `src/ui/` — Preact コンポーネント

| ファイル | 役割 |
| --- | --- |
| `app.jsx` | 外枠: ハッシュルーティング (`#/battles` / `#/teams` / `#/stats` / `#/settings` と対戦画面)、下部ナビ、同期状態と通知、例外時の復旧画面 |
| `home.jsx` | 対戦一覧 |
| `teams.jsx` | 構築の一覧と編集 |
| `stats.jsx` | 統計画面 |
| `settings.jsx` | 設定 (Gist 同期・使用率データ・バックアップ) |
| `cloud-settings.jsx` | アカウント同期 (Firebase / 自前サーバー) の設定 |
| `battle.jsx` | 対戦画面の枠。上部タブは **選出 / 盤面 / ダメージ / ログ / 傾向** の5つ。`boardContext` を作って各タブへ配る。TurnBar は盤面タブのときだけ中央カラムに移す (二重配置すると状態が割れるため) |
| `select.jsx` | 選出タブ: 相手6体の入力、選出ルール適用、カバー表とメガ相性 |
| `arena.jsx` | 盤面タブの配置: 自分パネル (左) / 中央カラム (ターン数・天候・フィールド・ターン終了) / 相手パネル (右) |
| `play.jsx` | 盤面の入力そのもの (約1,120行)。パネル表示、技の入力フォーム (MoveAction)、交代プレビュー、ターン終了バー (TurnBar)、天候・フィールド (FieldBar)、登場時特性の確認バナー、行動順警告バナー |
| `turn.jsx` | ログタブ: バトルログ (タップで修正)、記録の修正フォーム。入力は play.jsx 側で行い、ここは表示と修正 |
| `damage-overview.jsx` | ダメージタブ: 与ダメージと被ダメージを左右に並列表示 |
| `dmglab.jsx` | ダメージタブ内の詳細計算 (相手の配分・性格・持ち物・特性を手で動かして試す) |
| `analysis.jsx` | 傾向タブ (`PredictTab`): 記録からの行動予測・ダメージ表・素早さなどの分析表示 |
| `board.jsx` (ui) | ダメージの帯 (残り HP バー) の共用部品。engine の `board.js` とは別物なので注意 |
| その他 | `common.jsx` (共用部品・Sprite 等)、`hp-input.jsx` / `step-range.jsx` / `status-input.jsx` / `boostrow.jsx` (入力部品)、`pickrules.jsx` / `class-pickrules.jsx` / `selection-assessment.jsx` / `rule-visual-editor.jsx` / `pickrule-ai-help.jsx` (選出ルールの編集)、`team-csv.jsx` / `team-export.jsx` / `battle-export.jsx` / `json-export.jsx` (入出力)、`shot-import.jsx` (スクショ取込)、`teamdiag.jsx` (構築診断)、`condition-icons.jsx` |

### `src/` 直下

| ファイル | 役割 |
| --- | --- |
| `main.jsx` | 起動: 保存バックエンドの選択 (IndexedDB → 使えなければ localStorage → メモリ)、store / Gist 同期 / アカウント同期の生成と配線、使用率スナップショットの読み込み、Service Worker 登録。`window.__pokememo = {store, syncer, cloud}` を公開する (ブラウザテストはこれを使う)。`?safe` で同期を止めた起動 |
| `store.js` | 端末内保存とアプリ全体の状態。キーは `team:<id>` / `battle:<id>` / `settings` / `usage:single` / `usage:double` / `draft:<battleId>`。レコードは `id` / `updatedAt` / `deleted` (削除の印、120日で掃除) を持つ。書き出し (バックアップ) はトークンを含まない |
| `sync.js` | Gist 同期。構築は1ファイル、対戦記録は月ごとのファイルに分けて保存。`mergeRecords` がレコード単位マージ |
| `cloud.js` | アカウント同期の窓口 (Firebase 部品の遅延読み込み・ログイン状態・開始/停止) |
| `cloud-sync.js` | アカウント同期の実体。Firebase は adapter として外から渡す (テストでは模擬)。保存先は `users/{uid}/teams/{id}` など、ドキュメントは `{u: updatedAt, d: 削除印, j: JSON文字列}` |
| `cloud-server.js` | 自前サーバー (`server/server.js`) 用の adapter (SSE で受信、25秒ごとの合図で死活判定) |
| `cloud/firebase-entry.js` | Firebase SDK のバンドル入口 (`docs/cloud.js` になる) |
| `usage.js` | 使用率データの読み込みと更新 (同梱スナップショット → 端末に更新済みがあればそちら。更新元は pkmn/smogon の `gen9championsbattlestadiumsingles` / `gen9championsvgc2026`) |
| `styles.css` | 全体の意匠 (後述「デザイン」) |

### `src/generated/` — 生成データ (手で編集しない)

| ファイル | 生成元 |
| --- | --- |
| `dex.json` | `npm run data` (`scripts/build-data.mjs`)。入力は `raw/` の PokeAPI CSV・Showdown データ・Smogon 使用率と @smogon/calc |
| `move-effects.json` | `node scripts/audit-mechanics.mjs` が書き出す (**package.json に登録されていない**ので注意)。技効果の表 |
| `sprites.json` | `scripts/build-sprites.mjs` (Showdown の画像を固定同梱。更新時は対応と revision を確認してから) |
| `selection-example.json` | 選出評価 v3 の記入例 (UI が読み込む) |

元データの取得は `sh scripts/fetch-raw.sh` (`raw/` は .gitignore 対象)。
アイコン類は `scripts/make-icons.mjs`。

### その他

- `static/`: `index.html` / `sw.js` (Service Worker) / `manifest.webmanifest` / アイコン / `diag.html` (診断ページ)。ビルド時に `docs/` へコピーされる
- `server/`: 自前同期サーバー (Node 製)。`server/README.md` と `server/USAGE.md` 参照
- `data/selection-v3/`: 選出評価 v3 のルール・記入例 CSV
- `audit/mechanics-catalog.json`: 技・特性・持ち物の対応範囲の監査用カタログ
- `docs/design/`: 選出まわりの設計文書 (`selection-v3.md`、`class-selection.md`)。**公開ルート `docs/` の中にある**ので、そのまま公開される点に注意

## 中核アーキテクチャ

### 「入力を記録し、再生で盤面を導出する」方式

対戦データ (`battle` オブジェクト) の正本は、盤面の状態ではなく **入力の時系列** です。

- `battle.turns[]` がターン列、各ターンが `acts[]` (行動・出来事) を持つ。各行動には
  **入力の控え `act.in`** が付いており、これが再生用の入力そのもの
- `battle.start` に最初の状態 (盤面・選出・相手の初期情報) のスナップショットを保持する
- 現在の盤面 `battle.state` (場のポケモン・HP・ランク・天候など) は導出結果であり、
  `replay(battle, usage)` が `start` から全ターンを `addAct` / `addEvent` で入れ直して作り直す
- 途中のターンは `turn.before` (そのターン開始時点のスナップショット) を持ち、編集時は
  変更ターンの直前から部分再生する。`before` は直近 `UNDO_DEPTH` (=6) ターン分だけ残す
- 過去の入力を編集・削除・並び替えすると `replay` が走り、以降の盤面・判明情報・
  能力の絞り込みがすべて再計算される。行動から判明した情報 (技・持ち物・絞り込み) は
  再生で作り直し、手で入れた情報 (行動に出てこない技・持ち物・特性) は残す、という
  線引きが `replay` 内にある

再生できる条件は `canReplay(battle)`: `start` (または先頭ターンの `before`) が残っていて、
すべての出来事に入力の控えがあること。

### 旧形式の対戦と変換

入力の控え (`in`) が付く前の版で記録した対戦は、そのままでは再生できません。
`convertLegacyBattle` が、出来事の表示文 (`text`) から日本語名の逆引きで入力を復元し、
**再生した最終盤面が変換前の最終盤面と完全一致した場合だけ**変換を確定します。
復元できない出来事が1つでもあれば、対戦を変更せずに辞退します (安全側の設計)。
なお、実際の利用者の端末にある旧データでの変換は未検証です。

### 推定 (相手の見えていない情報)

- 相手 (`newOpp`) は判明情報と絞り込みマスクを持つ: `statOk` (能力ごとの「性格補正×SP」候補)、
  `speOk` (素早さ候補)、`scarfLikely` など
- 観測のたびに `infer-dmg.js` / `infer.js` / `infer-hp-effects.js` が候補を狭める。
  ダメージ逆算に使えない技 (威力が場の条件で変わる技など) は `inferable()` で除外される
- 表示側は `assume.js` (使用率ベースの想定) と `estimate.js` (観測で絞れた範囲) を使い分ける。
  使用率に基づく想定はあくまで計算上の前提で、未判明の特性で記録上のタイプ・天候・
  ランク等を自動変更しない

### 保存と下書き

- 保存は `store.js` 経由で IndexedDB (DB 名 `pokememo`、キーバリュー1ストア)。
  書き込みは入力順に直列化され、失敗は画面に出て再試行できる
- **入力途中の下書き** は `draft:<battleId>` キーで端末内だけに保存される
  (対戦レコードには混ぜないので、同期・書き出しの対象にならず、保存形式の互換にも影響しない)。
  中身は `{v, turn, undoRevision, act, megaPrev, savedAt}` で、復元は
  ターン番号と `undoRevision` (取り消し・再計算のたびに増える版数) が一致するときだけ

## 主要な仕様・設計判断

### ダメージ予測の定義 (最小・最大)

盤面の予測表示は **最小と最大の2行だけ** です (全体範囲の行は出しません)。
定義は `src/engine/damage-range.js` が正本です:

- 受ける側が相手のとき:
  - **最小 = 「耐久全振り」**: 観測で確定していない残りの能力 Pt を、すべて耐久
    (HP・防御・特防) に最適な形で振った場合のダメージ
  - **最大 = 「耐久無振り」**: 耐久を観測で確定した最小にした場合のダメージ
  - どちらも観測マスク・性格・SP 合計66を満たす配分の中から作り、**確定済みの配分は前提として尊重**する
- 受ける側が自分のとき (相手の攻撃の予測): 攻撃側の配分候補の両端で範囲を求め、
  「最小側」「最大側」と表示する
- 特殊な参照をする技など配分シナリオで計算しないものは「想定配分」の1行になる
- 各行には乱数幅と、その攻撃を受けた後の **残り HP バー** (残る分 = 実色、失う分 = 赤い縞、
  乱数で揺れる範囲 = 帯) を併記する。ダメージタブのセルも同じ2パターンを分けて表示する

### 交代は「プレビュー → 確定」で統一

- パネル上部の控えアイコンをタップすると、そのポケモンが盤面に **プレビュー** 表示される
  (「プレビュー中 (まだ場に出ていません)」のバナーと「交代確定」「もどす」)。
  プレビューは UI 状態だけであり、**「交代確定」を押すまで対戦データは一切変わらない**
- 技入力中に相手の控えをプレビューすると、ダメージ予測の対象がプレビュー中のポケモンに
  切り替わる (記録対象そのものは変わらない)
- 交代技 (とんぼがえり・ボルトチェンジ等、`PIVOT_MOVES`) の交代先と、強制交代技
  (ドラゴンテール・サークルスロー・ほえる・ふきとばし、`FORCE_MOVES`) で出てくる先も、
  同じく控えアイコンから選ぶ流れに統一している。確定は通常の「記録」ボタン
- だっしゅつボタン・レッドカード等の「当たったあとの交代」(`act.eject`) は技ではないため対象外で、
  従来のチップ選択のまま

### 型推定チップ

`estimate.js` の `inferenceChips` が、絞り込みの結論を短い文言にして相手パネルに常時表示します
(例: 「A特化確定」「H振り濃厚」「スカーフ濃厚」)。文言の決め方は同関数のコメントが正本で、
十分に絞れた能力だけを言葉にし、絞れていない能力は出しません。推定エンジン自体とは分離されています。

### 行動順の警告

ターン終了時、`endTurn` が `inferSpeeds` の結果から想定外の行動順を検出して
`t.speWarn` に保存し、相手パネルに警告バナーを出します。種類は3つ:

- スカーフか素早さ投資の可能性 (想定外の先行)
- 推定と矛盾 (相手が推定より速い可能性)
- 想定外に先行 (相手は推定より遅い可能性)

優先度技・行動順不明 (noOrder) のターン・トリックルーム等では抑制されます。
表示は直近に閉じたターンの分だけです。

### 傾向タブの集計ルール

`src/engine/tendency.js` が正本です。要点:

- 集計対象は **過去の実戦記録のみ** (仮想盤面と削除済みを除外)。**現在の対戦は含めない**
- 行動回数 n = 技を使った回数 + 交代した回数 (行動不能は母数から除外し、件数だけ別に返す)
- 技の % = その技の回数 / n、交代先の % = その交代先の回数 / 交代の合計回数。分母は常に表示する
- 現在の対面との対面行動が **3回以上** (`MATCHUP_MIN`) あれば対面別の集計を優先し、
  少なければ種族全体の集計にフォールバックする (どちらの集計かはラベルで明示)
- 自分側のパネルには自分の傾向が対称に表示される

### 選出カバー表とメガ相性

選出タブの「選出カバーとメガ相性」(`selection-coverage.js`): 選んだ3体それぞれについて、
相手6体への最良の打点と受けを判定 (勝てる / 五分 / 厳しい) し、カバーできない相手を警告します。
メガ相性は自分メガ × 相手メガの行列で、メガ後の素早さと互いの最良技の %・確定数を比べます。
前提は使用率ベースの想定であり、相手の型が未判明な間の目安です。

### 盤面レイアウトのコンセプト

- コンセプトは「ソフト上に対戦環境を再現し、対戦に必要な情報を一望できる」こと。
  **iPad 横向き前提で、基本はページスクロールなし**
- 盤面は **自分パネル (左) / 中央カラム / 相手パネル (右)**。中央カラムにターン数・
  天候・フィールド・入力位置・大きな「ターン終了」ボタンを集約する
- 各パネルは **ステータス / 技・ダメ計 / 傾向** の3タブ (全ページをマウントしたまま切り替えるので、
  切り替えても計算や入力途中の内容は保持される)
- 技・ダメ計タブの入力配置は利用者の手描きスケッチで確定した形:
  **左に技4つを縦に並べ、右に最小/最大の予測ボックス (タップでシナリオ選択) と
  結果チップ (急所・外し・守られた・行動不能・タスキで耐えた等)、
  全部の下に全幅の横長 HP バー (相手の残り HP 入力)、その下に反動・回復等の HP 入力と記録ボタン**
- 登場時特性が未確認の相手には、相手パネルに警告バナー
  (「特性が判明しましたか？」+「○○が発動した」「発動しなかった／まだ不明」) を出す。
  単一候補の特性は自動で適用される

### 対戦中の入力仕様

- HP の入力は非対称: **自分は実数、相手は %** (ゲーム内の表示に合わせる)
- 技を選んで、相手の残り HP を入力して「記録」。**HP 欄を未入力のまま記録すると
  「HP 未確認」(`hpUnknown`) として保存され、予測値を実測として扱わない**
  (専用の「HP不明」ボタンはない)
- 行動の入力が追いつかないときは「未入力のまま次へ」。そのターンは「未入力あり」として残り、
  行動順の推定には使われない
- ターン終了時の確認事項 (終了後 HP・途中 HP など) は、関係する事象があるターンだけ表示され、
  「確認事項 N件」と示される。ないターンは1タップで終了できる
- 同じターン内の行動はログから並び替えでき、「行動順が不明」も付けられる
  (ターン終了時の補正を含む記録は並び替え不可)
- 相手の技の PP 残数は技ボタンに `残り/最大` で表示される

### デザイン

標準意匠は **「アリーナ」** (暗いスタジアムに光る情報パネル) です。`src/styles.css` 冒頭の
CSS 変数が正本: 深い紺の放射グラデーションの地、陣営色 (自分 = 青 `--me`、相手 = 赤 `--opp`) の
発光するパネル縁、暗い溝の中で光る HP バー、要点の数字は等幅・太字。警告バナーは暗い地でも
目立つよう琥珀色を強めています。意匠は CSS 変数経由で全画面に効くので、色を変えるときは
変数から直してください。

## 開発の進め方

### コマンド

必要ライブラリ: `@smogon/calc` (ダメージ計算)、`preact` (画面)、`esbuild` (ビルド)、
`playwright` (ブラウザテスト、devDependencies)。

```sh
npm install
npm test                          # 単体テスト (node --test tests/*.test.mjs)
npm run build                     # src/ から docs/ を生成
node tests/serve.mjs 4173         # docs/ を http://127.0.0.1:4173/ で配信して目視確認
node tests/e2e.mjs                # 実ブラウザの通し確認
node tests/fast-input.mjs         # 短縮入力・画面切り替え・下書き復元など (3つのビューポートで検証)
node tests/damage-overview.mjs    # ダメージタブの表示確認
node tests/stats-input.mjs        # 統計画面の入力確認
```

図鑑や使用率スナップショットを作り直すとき:

```sh
sh scripts/fetch-raw.sh
npm run data
npm run build
```

### テストの内訳

- **単体テスト** (`npm test`): `tests/*.test.mjs` の45ファイル・**504件**。
  エンジン・同期・選出・推定などを Node だけで検証する。変更の前後で必ず実行し、
  件数が減ったり失敗が増えたりしていないことを確認する
- **ブラウザテスト** (`tests/*.mjs` のうち `*.test.mjs` でないもの): Playwright (Chromium) で
  `docs/` を配信 (`tests/serve.mjs` の `serve()`) して実画面を操作する。
  `fast-input.mjs` (入力フロー全般)、`e2e.mjs` (通し)、`damage-overview.mjs`、
  `hp-visibility.mjs`、`end-turn-input.mjs`、`recovery-input.mjs`、`undo-input.mjs` など、
  機能ごとに入力検証ファイルがある。UI を変えたら関係するものを実行する
- **既知の flaky**: `tests/cloud.test.mjs` の「2台の端末でリアルタイムに行き来する」が
  稀に1件失敗します。単独実行や再実行で通れば既知の問題として扱ってください
  (整備前からの既存事象で、原因切り分けは未了)

### 変更時の作法

- 原則は **挙動変更なし** (見た目・計算結果・保存データ形式を変えない)。
  変える必要があるものは、理由を添えて別タスクに分ける
- 1テーマ = 1コミットを目安に小さく分ける。`docs/` の生成物は各変更の最後に
  `npm run build` でまとめて作り直す
- 定数・ロジック・仕様は「正本を1か所」とし、コピーを作らない
  (Phase 1 で定数の一元化を実施済み。詳細は CLEANUP_PLAN.md)

## 未完・注意点 (地雷メモ)

引き継ぎ手が踏みやすい箇所を正直に残します。

- **Phase 4 (構造分割) は未着手**: `src/engine/flow.js` は約1,950行のモノリス
  (行動追加・ターン終了・再生/編集・取り消し・HP逆算が混在)、`battle.js` も約710行。
  分割は互換性テストを先に足してから1テーマずつ。計画は CLEANUP_PLAN.md の Phase 4
- **同期のマージ処理が3実装ある**: `sync.js` の `mergeRecords`、`cloud-sync.js`、
  `store.js` 内の処理で、updatedAt 比較 + 削除印の期限切れ破棄が重複している。
  片方だけ直すと方式間で挙動がずれるので注意
- **版番号フィールドが混在**: 選出まわりで `version` / `dataVersion` / `schemaVersion` が
  併存している (pickrule / class-pickrule / selection-assessment で別々)
- **フィールド名が未統一**: UI の短縮形 (`calc.js` の `TERRAINS`: エレキ / グラス / ミスト / サイコ) と
  ログ用の正式名 (`battle.js` の `TERRAIN_JA`: エレキフィールド等) は **表示文字列が違うため
  意図的に別管理** のまま。統一するなら表示側の判断が先に必要。
  なお天候名は一元化済み (`calc.js` の `WEATHER_JA` が正本)。
  同様に `NO_INTIMIDATE` (battle.js) と `NO_INTIMIDATE_DROP` (board.js) は
  名前が似ていても意味が違う別物 (前述)
- **技効果データが3系統ある**: 生成 JSON (`src/generated/move-effects.json`)、
  `battle.js` と `flow.js` の手書き表。食い違いうるので、技の挙動を直すときは3か所を見る
- **`dex.json` の短縮キーへの直接アクセスが散在**: `bs[5]` (素早さの種族値) や `s.ab` など、
  アクセサ層 (`dex.js`) を迂回した参照が多い。生成データの形を変えると広く壊れる
- **旧形式データの変換は実機の旧データで未検証** (前述)。変換は検証一致時のみ確定し、
  失敗しても元の対戦は壊れない設計だが、実データでの成功率は未確認
- **レビュー文書は現行仕様ではない**: ルートの `SYSTEM_REVIEW.md` / `MECHANICS_AUDIT.md` /
  `DESIGN_REVIEW.md` / `DAMAGE_REVIEW.md` / `END_TURN_REVIEW.md` は日付付きの検証記録。
  仕様の確認はコードと CLEANUP_PLAN.md / UX_PLAN.md を優先する
- **PP 残数と前ターンの要約は改善余地として残っている** (UX_PLAN.md の改善候補。
  PP 残数は技ボタンに表示済みだが、前ターンの自動要約表示は弱いまま)
