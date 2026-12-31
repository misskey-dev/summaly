(unreleased)
------------------

### パフォーマンス改善

* `summarize` を持つプラグインに当たらない URL では、リダイレクト先を調べる `HEAD` を送らず、`GET` でリダイレクトをたどった応答をそのまま要約するようにしました。ページ 1 件あたり、相手サイトへの要求が 1 回減ります
  * プラグインの `test` は、リダイレクト前の URL でも呼ばれるようになりました

6.0.0 / 2026/12/21
------------------

v6 では、内部実装を一から見直し、よりパフォーマンスが向上したほか、プラグインシステムの刷新により、プラグインの開発における開発者体験を改善しています。

`summaly()` の呼び出し方と `SummalyResult` の形は v5 と変化していません。

### 破壊的変更

* Node.js `^22.22.2 || ^24.17.0 || >=26.4.0` が必要になりました
* `package.json` に `exports` を追加し、各部をサブパスエクスポートにより取り出せるようになりました（任意の深いパスの import はできません）
* Fastify プラグインのデフォルトエクスポートを廃止し、`@misskey-dev/summaly/fastify` の `fastifySummaly` に移動しました
  * fastify は optional な peerDependencies になり、自動ではインストールされません
* プラグインシステムを刷新しました
  * **【重要】** プラグインは `@misskey-dev/summaly/plugin` の `defineSummalyPlugin()` で定義できます。`summarize` は通信のための関数を持つ `ctx` (`SummalyPluginContext`) を引数で受け取ります。
  * **【重要】** `name` が必須になりました。`summaly:` で始まる名前は組み込みプラグイン用に予約されています
  * `summaly()` 実行時に渡したプラグインは、組み込みプラグインより先に `test` されます。
  * **【重要】** `summarize` が `null` を返すと、`failed summarize` のエラーではなく、汎用の規則で要約します
  * 要約の内容を調整するための `transform` を追加しました。どの処理で要約したか（プラグインの `summarize` か汎用の規則か）にかかわらず、`test` が合うプラグインの `transform` がすべて、組み込み → `summaly()` 実行時に渡したプラグインの順に適用されます
    * `summarize` と `transform` はどちらか一方だけでも定義できます。`transform` だけのプラグインは URL を横取りしません
  * `GeneralScrapingOptions` 型を廃止しました。プラグインの型はルートではなく `@misskey-dev/summaly/plugin` から公開します
* `summalyDefaultOptions` を廃止しました。既定値を変えるには `createSummaly(base)` を使ってください
* ルートから公開する型を `SummalyResult`、`SummalyOptions`、`SummalyInstance`、`Player` にしました（`Summary` は `@misskey-dev/summaly/plugin` から公開します）
* `agent` の型が got の `Agents` から `{ http?: http.Agent, https?: https.Agent }` になりました
  * プライベート IP アドレスの判定を agent に任せるかどうかは、scheme ごとに決まります。`agent.http` だけを渡した場合、`https:` の要求は summaly が判定します。
* Fastify プラグイン（スタンドアロンサーバー）が要約に失敗したときの応答を `{ error: { name, message, statusCode?, statusMessage?, isPermanentError?, code? } }` にしました
* スタンドアロンサーバーは `built/server.js` ではなく `built-server/server.mjs` になり、npm パッケージには含まれなくなりました

### 新機能

* YouTube の URL の開始位置（`t=1m5s` など）を、埋め込みプレイヤーの URL に `start` として引き継ぐようになりました (#99)
* `createSummaly(base)` で、設定と接続を共有する summaly のインスタンスを作れるようになりました
  * `close()`（と `await using`）で、実行中の要約を待ってから接続を閉じます
* `@misskey-dev/summaly/cache` を追加しました。キャッシュ（`SummaryCache`）と同時要求の共有（`InflightCoordinator`、`InProcessCoordinator`）を、渡したときだけ使います
* プラグインの `ctx` を通した通信にも、プライベート IP アドレスの遮断・`agent`・`proxy`・User-Agent・タイムアウト・サイズ上限がかかります
* `allowedPrivateNetworks` オプションで、プライベート IP アドレスの遮断から除外するネットワークを指定できるようになりました
* `proxy` オプションで、外向きのプロキシを指定できるようになりました
* Fastify プラグインが、Misskey が Summaly プロキシに送るクエリ（`userAgent`、`followRedirects`、タイムアウト、サイズ）を読むようになりました
  * 登録時のオプションがクエリより優先され、タイムアウトとサイズはクエリで厳格化できますが、設定値以上に緩和することはできません
* Fastify プラグイン（スタンドアロンサーバー）が、成功した要約の応答に `Cache-Control` ヘッダーを付けるようになりました
  * 既定値は `public, max-age=86400, stale-while-revalidate=43200` です。`cacheControl` オプション（スタンドアロンサーバーでは `SUMMALY_CACHE_CONTROL`）で変更でき、`false` に設定すると付与しません
* スタンドアロンサーバーの機能を拡充しました
  * `GET /healthz` を追加しました
  * 結果を短時間キャッシュし、同じ URL への同時の要求を 1 本にまとめます（`SUMMALY_CACHE_TTL`、`SUMMALY_ERROR_CACHE_TTL`）
  * `SUMMALY_ALLOWED_PRIVATE_NETWORKS` と `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` を読むようになりました
  * 依存を 1 ファイルにバンドルし、Docker イメージを軽量化しました
	* `HEALTHCHECK` を追加しました

### 挙動の変化

* プライベート IP アドレスの遮断を、応答を受け取った後ではなく接続する前に行います。リダイレクトの各段と、oEmbed・favicon の要求も対象です
* 必要ない場面ではページの `<head>` だけを解析するようにし、本文の解析を効率化しました
* 文字コードの判定を改善しました
* `contentLengthLimit` が、受信したバイト数に加えて展開後のバイト数にもかかります。圧縮された応答でも `content-length` ヘッダーを上限と比べます
* タイムアウトに `0` を指定すると、タイムアウトしなくなります
* oEmbed と favicon の要求にも、User-Agent・タイムアウト・サイズ上限がかかります
* URL の検証処理を強化しました
* 1 つのインスタンスの要求どうしで、サイトへの接続を短時間使い回します
* 抽出結果の細部が変わる場合があります

### バグ修正

* ページ内のアイコンなどの `<svg>` に含まれる `<title>` が、ページのタイトルとして扱われる問題を修正

5.6.0 / 2026/11/12
------------------

* スタンドアロンサーバーとして起動する際に、環境変数で `SummalyOptions` やリッスンするアドレス・ポートを指定できるように
  * `pnpm serve` (`node built/server.js`) で起動します。指定できる環境変数については README.md を参照してください
  * デフォルトでは `localhost:3000` でリッスンします
* スタンドアロンサーバーの起動に fastify-cli を使用しないように
* Dockerfile を追加・Dockerでの起動に対応
  * 起動方法・ビルド方法は README.md を参照してください
* oEmbedのレスポンスが不正なときにエラーが発生する問題を修正
* 依存関係の更新

5.5.2 / 2026/09/18
------------------

* Amazon, Wikipedia のプラグインで `thumbnailStyle` が返されない問題を修正
* 依存関係の更新

5.5.1 / 2026/06/20
------------------

* 現在お使いの summaly のバージョンの export の型が `any` になっている問題を修正

5.5.0 / 2026/06/20
------------------

* デフォルトの User Agent に、summaly の readme へのリンクを含めるようにしました。
* 現在お使いの summaly のバージョンを export するように
* 依存関係の更新

5.4.0 / 2026/05/11
------------------
* テキストのデコードに `TextDecoder` を使用するように
  * いくつかの文字コードを採用しているサイトにて文字化けを抑制します
* `twitter:card` タグの値を `thumbnailStyle` として取り出せるように
  * 現在は `summary` および `summary_large_image` の場合のみ値を返し、その他の場合は `null` となります
* 依存関係の更新

5.3.0 / 2026/05/02
------------------
* summalyをバンドルしてビルドするように
  * パスを参照してsummalyの特定のファイルをインポートしている場合はそれらが使用できなくなりますが、想定されている使用方法ではないためBreaking Changeと見做していません。
* 依存関係の見直し
* `SummalyResult`型をexportするように
* summalyを別のプロジェクトにバンドルして使用できない問題を修正
* 依存関係の更新

5.2.5 / 2025/10/22
------------------
* 依存関係の更新

5.2.4 / 2025/10/01
------------------
* 依存関係の更新

5.2.3 / 2025/07/19
------------------
* パッケージが使用できない問題を修正

5.2.2 / 2025/07/06
------------------
* 最初のHEADリクエストにUAが反映されない問題を修正
* 依存関係の更新
* テストスイートをVitestに変更

5.2.1 / 2025/04/28
------------------
* セキュリティに関する修正

5.2.0 / 2025/02/05
------------------
* センシティブフラグの判定を `<meta property="rating">` および `rating` ヘッダでも行うように
* Bluesky（bsky.app）のプレビューに対応
* `fediverse:creator` のパースに対応
* 依存関係の更新
* eslintの設定を更新

5.1.0 / 2024-03-18
------------------
* GETリクエストよりも前にHEADリクエストを送信し、その結果を使用して検証するように (#22)
* 下記のパラメータを`summaly`メソッドのオプションに追加
  - userAgent
  - responseTimeout
  - operationTimeout
  - contentLengthLimit
  - contentLengthRequired

5.0.3 / 2023-12-30
------------------
* Fix .github/workflows/npm-publish.yml

5.0.2 / 2023-12-30
------------------
* Fix .github/workflows/npm-publish.yml

5.0.1 / 2023-12-30
------------------
* Fix .github/workflows/npm-publish.yml

5.0.0 / 2023-12-30
------------------
* support `<link rel="alternate" type="application/activitypub+json" href="{href}">` https://github.com/misskey-dev/summaly/pull/10, https://github.com/misskey-dev/summaly/pull/11
  * 結果の`activityPub`プロパティでherfの内容を取得できます
* branch.ioを用いたディープリンク（spotify.link）などでパースに失敗する問題を修正 https://github.com/misskey-dev/summaly/pull/13
* Twitter Cardが読めていない問題を修正 https://github.com/misskey-dev/summaly/pull/15
* 'mixi:content-rating'をsensitive判定で見ることで、dlsiteなどでセンシティブ情報を得れるように https://github.com/misskey-dev/summaly/pull/16
* sitenameをURLから生成する場合、ポートを含むように (URL.hostname → URL.host)
* `Summary`型に`url`プロパティを追加した`SummalyResult`型をexportするように
* `IPlugin`インターフェースを`SummalyPlugin`に改称

4.0.2 / 2023-04-20
------------------
* YouTubeをフルスクリーンにできない問題を修正

4.0.1 / 2023-03-16
------------------
* oEmbedの読み込みでエラーが発生した際は、エラーにせずplayerの中身をnullにするように

4.0.0 / 2023-03-14
------------------
* oEmbed type=richの制限的なサポート
* プラグインの引数がWHATWG URLになりました

3.0.4 / 2023-02-12
------------------
* 不要な依存関係を除去

3.0.3 / 2023-02-12
------------------
* agentが指定されている（もしくはagentが空のオブジェクトの）場合はプライベートIPのリクエストを許可

3.0.2 / 2023-02-12
------------------
* Fastifyのルーティングを'/url'から'/'に

3.0.1 / 2023-02-12
------------------
* ES Moduleになりました
  - `import { summaly } from 'summaly';`で関数をインポートします
  - デフォルトエクスポートはFastifyプラグインになります
* https/http agents options
* サーバーのコマンドはnpm run serveになりました

2.7.0 / 2022-07-09
------------------
* accept XHTML
* update got to 11.8.5

2.6.0 / 2022-06-18
------------------
* Improve player detection

2.5.0 / 2021-12-17
------------------
* プライベートIPアドレス等は拒否するように
* Update dependencies

2.3.1 / 2019-09-02
------------------
* Fix amazon support
* Update dependencies

2.3.0 / 2019-06-18
------------------
* Lang support

2.2.0 / 2018-08-29
------------------
* Add standalone server

2.1.4 / 2018-08-22
------------------
* Fix bug

2.1.3 / 2018-08-16
------------------
* Fix bug

2.1.2 / 2018-08-11
------------------
* Fix bug

2.1.1 / 2018-08-10
------------------
* Fix bug

2.1.0 / 2018-08-09
------------------
* Add twitter:player support
* Dependency updates

2.0.6 / 2018-05-18
------------------
* Fix bug

2.0.5 / 2018-05-18
------------------
* Fix bug

2.0.4 / 2018-04-18
------------------
* Dependencies update

2.0.3 / 2017-05-06
------------------
* Improve title cleanuping

2.0.2 / 2017-05-04
------------------
* Support more favicon cases #64
* Update some dependencies
* Bug fix

2.0.1 / 2017-03-11
------------------
* Update some dependencies
* Some refactors

2.0.0 / 2017-02-08
------------------
* **[BREAKING CHANGE] Renamed: Plugins: Method `summary` is now `summarize`**
* Some refactors

1.6.1 / 2017-02-06
------------------
* Fix the incorrect type definition

1.6.0 / 2017-02-05
------------------
* Add user-defined plugin support #22
* Add `followRedirects` option #16
* Add `url` property to result #15

1.5.0 / 2017-01-31
------------------
* Improve: Check favicon exist #7
* [Plugin:Wikipedia] Improve: Clip description #11
* Fix: Import the missing function

1.4.1 / 2017-01-30
------------------
* [Plugin:Wikipedia] Fix bug

1.4.0 / 2017-01-30
------------------
* Follow redirects #5

1.3.0 / 2017-01-15
------------------
* Improve: Better Wikipedia support #2
* Remove babel completely

1.2.7 / 2016-12-11
------------------
* iroiro
* Remove babel

1.2.6 / 2016-10-23
------------------
* Bug fix

1.2.5 / 2016-10-23
------------------
* Fix type definitions problem

1.2.4 / 2016-09-22
------------------
* Fix: Add missing dependency

1.2.3 / 2016-09-15
------------------
* Improvement

1.2.2 / 2016-09-15
------------------
* Bug fix

1.2.1 / 2016-09-15
------------------
* Some improvements
* Some bug fixes

1.2.0 / 2016-09-15
------------------
* Amazon support

1.1.3 / 2016-09-15
------------------
* [Plugin:Wikipedia] Bug fix

1.1.2 / 2016-09-15
------------------
* Bug fix

1.1.1 / 2016-09-15
------------------
* Bug fix

1.1.0 / 2016-09-15
------------------
* Some improvements

1.0.0 / 2016-09-15
------------------
**[BREAKING CHANGE] なんかもうめっちゃ変えた**

0.0.1 / 2016-09-13
------------------
* :bug: Some bug fixes
  * https://github.com/syuilo/summaly/commit/65de5ae1fbf6a0f4dacccc12f2a2e027142ae4b0
  * https://github.com/syuilo/summaly/commit/33132b2ba2744835c52b72da4c4c8b854b0d2045

0.0.0 / 2016-09-13
------------------
Initial release
