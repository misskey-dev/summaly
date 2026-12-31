import { readFileSync } from 'node:fs';
import type http from 'node:http';
import { afterEach, describe, expect, test } from 'vitest';
import { createScrapeContext, type ScrapeContext } from '@/context.js';
import { StatusError } from '@/http/status-error.js';
import { defineSummalyPlugin, type SummalyPlugin, type SummalyPluginDefinition, type Summary } from '@/plugin/index.js';
import { createPluginContext } from '@/plugin/context.js';
import { isSummalyPlugin } from '@/plugin/define.js';
import { amazon } from '@/builtin-plugins/amazon.js';
import { bluesky } from '@/builtin-plugins/bluesky.js';
import { branchioDeeplinks } from '@/builtin-plugins/branchio-deeplinks.js';
import { builtinPlugins } from '@/builtin-plugins/list.js';
import { parseStatusId, twitter } from '@/builtin-plugins/twitter.js';
import { wikipedia } from '@/builtin-plugins/wikipedia.js';
import { parseStartTime, youtube } from '@/builtin-plugins/youtube.js';
import type { SummalyOptions } from '@/types.js';
import { loopbackAgents } from './helpers/loopback-agent.js';
import { startTestServer, type TestServer } from './helpers/test-server.js';

type Received = { method: string; host: string; url: string; headers: http.IncomingHttpHeaders };

const servers: TestServer[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) {
		cleanup();
	}
	await Promise.all(servers.splice(0).map(s => s.close()));
});

/**
 * Starts a server that answers every request with `handler`, and a context whose agents route
 * every host to it. Returns the context and the requests the server received.
 */
async function loopback(
	handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
	options: SummalyOptions = {},
): Promise<{ ctx: ScrapeContext; received: Received[] }> {
	const received: Received[] = [];
	const server = await startTestServer((req, res) => {
		received.push({ method: req.method ?? '', host: req.headers.host ?? '', url: req.url ?? '', headers: req.headers });
		handler(req, res);
	});

	servers.push(server);
	const agents = loopbackAgents(Number(new URL(server.url).port));

	cleanups.push(() => agents.destroy());
	const ctx = createScrapeContext({ ...options, agent: { http: agents.http, https: agents.https } });

	cleanups.push(() => ctx.transport.close());

	return { ctx, received };
}

function send(res: http.ServerResponse, body: string, contentType: string) {
	const buf = Buffer.from(body);

	res.writeHead(200, { 'content-type': contentType, 'content-length': buf.length });
	res.end(buf);
}

describe('test()', () => {
	const cases: [string, SummalyPlugin, string, boolean][] = [
		...[
			'www.amazon.com',
			'www.amazon.co.jp',
			'www.amazon.ca',
			'www.amazon.com.br',
			'www.amazon.com.mx',
			'www.amazon.co.uk',
			'www.amazon.de',
			'www.amazon.fr',
			'www.amazon.it',
			'www.amazon.es',
			'www.amazon.nl',
			'www.amazon.cn',
			'www.amazon.in',
			'www.amazon.au',
		].map(host => ['amazon', amazon, host, true] as [string, SummalyPlugin, string, boolean]),
		['amazon', amazon, 'amazon.com', false],
		['amazon', amazon, 'smile.amazon.com', false],
		['amazon', amazon, 'www.amazon.com.au', false],
		['bluesky', bluesky, 'bsky.app', true],
		['bluesky', bluesky, 'www.bsky.app', false],
		['bluesky', bluesky, 'bsky.social', false],
		['wikipedia', wikipedia, 'ja.wikipedia.org', true],
		['wikipedia', wikipedia, 'en.m.wikipedia.org', true],
		['wikipedia', wikipedia, 'wikipedia.org', false],
		['wikipedia', wikipedia, 'ja.wikipedia.org.example.com', false],
		['branchio', branchioDeeplinks, 'abc123.app.link', true],
		['branchio', branchioDeeplinks, 'ABC.app.link', true],
		['branchio', branchioDeeplinks, 'spotify.link', true],
		['branchio', branchioDeeplinks, 'app.link', false],
		['branchio', branchioDeeplinks, 'a-b.app.link', false],
		['branchio', branchioDeeplinks, 'x.y.app.link', false],
		['branchio', branchioDeeplinks, 'open.spotify.link', false],
	];

	test.each(cases)('%s: %s → %s', (_name, provider, host, expected) => {
		expect(provider.test(new URL(`https://${host}/path`))).toBe(expected);
	});

	const youtubeCases: [string, boolean][] = [
		['https://www.youtube.com/watch?v=ID&t=260', true],
		['https://youtube.com/watch?v=ID&t=260', true],
		['https://m.youtube.com/watch?v=ID&t=260', true],
		['https://music.youtube.com/watch?v=ID&t=260', true],
		['https://youtu.be/ID?t=260', true],
		['https://www.youtube.com/shorts/ID?t=5', true],
		['https://www.youtube.com/watch?v=ID', false],
		['https://www.youtube.com/watch?v=ID&t=0', false],
		['https://www.youtube.com/watch?v=ID&t=abc', false],
		['https://www.youtube.com.example/watch?v=ID&t=260', false],
		['https://example.com/watch?v=ID&t=260', false],
	];

	test.each(youtubeCases)('youtube: %s → %s', (url, expected) => {
		expect(youtube.test(new URL(url))).toBe(expected);
	});

	const twitterCases: [string, string | null][] = [
		['https://x.com/XDevelopers/status/1234567890', '1234567890'],
		['https://twitter.com/XDevelopers/status/1234567890', '1234567890'],
		['https://www.x.com/XDevelopers/status/1234567890', '1234567890'],
		['https://www.twitter.com/XDevelopers/status/1234567890', '1234567890'],
		['https://mobile.x.com/XDevelopers/status/1234567890', '1234567890'],
		['https://mobile.twitter.com/XDevelopers/status/1234567890', '1234567890'],
		['https://x.com/XDevelopers/status/1234567890?s=20&t=abc', '1234567890'],
		['https://x.com/XDevelopers/status/1234567890/photo/1', '1234567890'],
		['https://x.com/XDevelopers/statuses/1234567890', '1234567890'],
		['https://x.com/i/status/1234567890', '1234567890'],
		['https://x.com/i/web/status/1234567890', '1234567890'],
		['https://x.com/XDevelopers', null],
		['https://x.com/XDevelopers/status/', null],
		['https://x.com/XDevelopers/status/abc', null],
		['https://x.com/XDevelopers/status/123abc', null],
		['https://x.com/a/b/status/1234567890', null],
		['https://x.com/home', null],
		['https://x.com.example/XDevelopers/status/1234567890', null],
		['https://api.x.com/XDevelopers/status/1234567890', null],
		['http://x.com/XDevelopers/status/1234567890', null],
		['http://twitter.com/XDevelopers/status/1234567890', null],
	];

	test.each(twitterCases)('twitter: %s → %s', (url, expected) => {
		expect(parseStatusId(new URL(url))).toBe(expected);
		expect(twitter.test(new URL(url))).toBe(expected !== null);
	});
});

describe('builtinPlugins', () => {
	test('amazon, bluesky, wikipedia, branchio, youtube, twitter の順で、名前は summaly: で始まる', () => {
		expect(builtinPlugins).toEqual([amazon, bluesky, wikipedia, branchioDeeplinks, youtube, twitter]);
		expect(builtinPlugins.map(p => p.name)).toEqual(['summaly:amazon', 'summaly:bluesky', 'summaly:wikipedia', 'summaly:branchio-deeplinks', 'summaly:youtube', 'summaly:twitter']);
	});
});

describe('amazon', () => {
	test('#title、#landingImage、#productDescription から title、thumbnail、description を取る', async () => {
		const page = readFileSync(new URL('./fixtures/amazon.html', import.meta.url), 'utf-8');
		const { ctx, received } = await loopback((_req, res) => send(res, page, 'text/html; charset=utf-8'));

		const summary = await amazon.summarize(createPluginContext(ctx, new URL('https://www.amazon.co.jp/dp/B000000000')));

		expect(summary).toEqual({
			title: 'KISS 原則の本',
			icon: 'https://www.amazon.com/favicon.ico',
			description: 'シンプルに保て、という原則を説明する本。',
			thumbnail: 'https://m.media-amazon.com/images/I/kiss.jpg',
			thumbnailStyle: 'summary_large_image',
			player: { url: null, width: null, height: null, allow: [] },
			sitename: 'Amazon',
			activityPub: null,
			fediverseCreator: null,
		});
		expect(received.map(r => [r.method, r.host, r.url])).toEqual([['GET', 'www.amazon.co.jp', '/dp/B000000000']]);
	});

	test('#productDescription がなければ meta description、twitter:player があれば player を返す', async () => {
		const page = `<html><head>
			<meta name="description" content=" meta の説明 ">
			<meta name="twitter:player" content="https://player.example.com/embed">
			<meta name="twitter:player:width" content="640">
			<meta name="twitter:player:height" content="360">
		</head><body><div id="title">T</div></body></html>`;
		const { ctx } = await loopback((_req, res) => send(res, page, 'text/html'));

		const summary = await amazon.summarize(createPluginContext(ctx, new URL('https://www.amazon.com/dp/X')));

		expect(summary).toMatchObject({
			title: 'T',
			description: 'meta の説明',
			thumbnail: null,
			thumbnailStyle: null,
			player: { url: 'https://player.example.com/embed', width: 640, height: 360, allow: ['fullscreen', 'encrypted-media'] },
		});
	});

	test('エンティティをデコードし、<noscript> の中の要素は使わない', async () => {
		const page = `<html><head>
			<meta name="description" content="A &amp; B">
		</head><body>
			<h1 id="title">C &lt;D&gt;</h1>
			<noscript><img id="landingImage" src="https://m.media-amazon.com/fallback.jpg"></noscript>
			<img id="landingImage" src="https://m.media-amazon.com/a.jpg?x=1&amp;y=2">
		</body></html>`;
		const { ctx } = await loopback((_req, res) => send(res, page, 'text/html'));

		const summary = await amazon.summarize(createPluginContext(ctx, new URL('https://www.amazon.com/dp/X')));

		expect(summary).toMatchObject({
			title: 'C <D>',
			description: 'A & B',
			thumbnail: 'https://m.media-amazon.com/a.jpg?x=1&y=2',
		});
	});
});

describe('bluesky', () => {
	test('GET で取得して汎用の抽出を行う', async () => {
		const page = '<html><head><title>Post</title><meta property="og:description" content="hello"></head></html>';
		const { ctx, received } = await loopback((req, res) => {
			if (req.url === '/') {
				send(res, page, 'text/html');
			} else {
				res.writeHead(404).end();
			}
		});

		const summary = await bluesky.summarize(createPluginContext(ctx, new URL('https://bsky.app/')));

		expect(summary).toMatchObject({ title: 'Post', description: 'hello', sitename: 'bsky.app' });
		expect(received[0]).toMatchObject({ method: 'GET', host: 'bsky.app', url: '/' });
	});
});

describe('wikipedia', () => {
	test('API を ctx の transport で取得して要約する', async () => {
		const extract = 'あ'.repeat(310);
		const body = JSON.stringify({ query: { pages: { 123: { title: 'KISSの原則', extract } } } });
		const { ctx, received } = await loopback((_req, res) => send(res, body, 'application/json; charset=utf-8'));

		const summary = await wikipedia.summarize(createPluginContext(ctx, new URL('https://ja.wikipedia.org/wiki/KISS%E3%81%AE%E5%8E%9F%E5%89%87')));

		expect(summary).toEqual({
			title: 'KISSの原則',
			icon: 'https://wikipedia.org/static/favicon/wikipedia.ico',
			description: 'あ'.repeat(300) + '...',
			thumbnail: 'https://wikipedia.org/static/images/project-logos/jawiki.png',
			thumbnailStyle: 'summary',
			player: { url: null, width: null, height: null, allow: [] },
			sitename: 'Wikipedia',
			activityPub: null,
			fediverseCreator: null,
		});
		expect(received).toHaveLength(1);
		expect(received[0].host).toBe('ja.wikipedia.org');
		expect(received[0].url).toBe('/w/api.php?format=json&action=query&prop=extracts&exintro=&explaintext=&titles=KISS%E3%81%AE%E5%8E%9F%E5%89%87');
		expect(received[0].headers['user-agent']).toBe(ctx.options.userAgent);
	});

	test('query.pages がなければ fetch failed', async () => {
		const { ctx } = await loopback((_req, res) => send(res, '{}', 'application/json'));

		await expect(wikipedia.summarize(createPluginContext(ctx, new URL('https://en.wikipedia.org/wiki/X')))).rejects.toThrow('fetch failed');
	});
});

describe('branchio-deeplinks', () => {
	test('$web_only=true を付けて汎用の抽出を行う', async () => {
		const { ctx, received } = await loopback((req, res) => {
			if (req.url?.startsWith('/abc')) {
				send(res, '<html><head><title>Deep</title></head></html>', 'text/html');
			} else {
				res.writeHead(404).end();
			}
		});

		const summary = await branchioDeeplinks.summarize(createPluginContext(ctx, new URL('https://example.app.link/abc?foo=1')));

		expect(summary?.title).toBe('Deep');
		const page = received.find(r => r.url.startsWith('/abc'));

		expect(page?.host).toBe('example.app.link');
		const query = new URL(page?.url ?? '', 'https://example.app.link').searchParams;

		expect(query.get('foo')).toBe('1');
		expect(query.get('$web_only')).toBe('true');
	});
});

describe('youtube', () => {
	const summaryWithPlayer = (url: string | null): Summary => ({
		title: 'Video',
		icon: null,
		description: null,
		thumbnail: null,
		thumbnailStyle: null,
		sitename: 'YouTube',
		player: { url, width: 640, height: 360, allow: ['fullscreen'] },
		sensitive: false,
		activityPub: null,
		fediverseCreator: null,
	});

	test.each([
		['260', 260],
		['260s', 260],
		['4m20s', 260],
		['4m20', 260],
		['1h', 3600],
		['1h2m3s', 3723],
		['2m', 120],
		['0', null],
		['', null],
		['s', null],
		['1x', null],
		['-5', null],
		['4:20', null],
		['9'.repeat(400), null],
	])('t=%s → %s', (t, expected) => {
		expect(parseStartTime(new URL(`https://www.youtube.com/watch?v=ID&t=${t}`))).toBe(expected);
	});

	test('t がなければ null', () => {
		expect(parseStartTime(new URL('https://www.youtube.com/watch?v=ID'))).toBeNull();
	});

	test('t を秒にして、埋め込みプレイヤーの URL に start として付ける', async () => {
		const { ctx } = await loopback((_req, res) => res.writeHead(404).end());
		const summary = summaryWithPlayer('https://www.youtube.com/embed/ID?feature=oembed');

		const transformed = await youtube.transform(summary, createPluginContext(ctx, new URL('https://www.youtube.com/watch?v=ID&t=4m20s')));

		expect(transformed).toEqual({
			...summary,
			player: { ...summary.player, url: 'https://www.youtube.com/embed/ID?feature=oembed&start=260' },
		});
	});

	test('youtube-nocookie.com の埋め込みにも付ける', async () => {
		const { ctx } = await loopback((_req, res) => res.writeHead(404).end());

		const transformed = await youtube.transform(
			summaryWithPlayer('https://www.youtube-nocookie.com/embed/ID'),
			createPluginContext(ctx, new URL('https://youtu.be/ID?t=90')),
		);

		expect(transformed.player.url).toBe('https://www.youtube-nocookie.com/embed/ID?start=90');
	});

	test.each([
		['プレイヤーがない', null],
		['YouTube の埋め込みでない', 'https://player.example/embed/ID'],
		['/embed/ 以外のパス', 'https://www.youtube.com/watch?v=ID'],
		['すでに start がある', 'https://www.youtube.com/embed/ID?start=10'],
		['URL として不正', 'not a url'],
	])('%s なら変えない', async (_label, playerUrl) => {
		const { ctx } = await loopback((_req, res) => res.writeHead(404).end());
		const summary = summaryWithPlayer(playerUrl);

		const transformed = await youtube.transform(summary, createPluginContext(ctx, new URL('https://www.youtube.com/watch?v=ID&t=260')));

		expect(transformed).toBe(summary);
	});
});

describe('twitter', () => {
	const oembed = (overrides: Record<string, unknown> = {}) => JSON.stringify({
		url: 'https://x.com/XDevelopers/status/1234567890',
		author_name: 'Developers',
		author_url: 'https://x.com/XDevelopers',
		html: '<blockquote class="twitter-tweet" data-dnt="true"><p lang="ja" dir="ltr">1 行目 &amp; <a href="https://x.com/hashtag/tag?src=hash">#tag</a><br><br>3 行目 <a href="https://t.co/abc">pic.x.com/abc</a></p>&mdash; Developers (@XDevelopers) <a href="https://x.com/XDevelopers/status/1234567890?ref_src=twsrc%5Etfw">December 21, 2026</a></blockquote>\n\n',
		width: 550,
		height: null,
		type: 'rich',
		cache_age: '3153600000',
		provider_name: 'X',
		provider_url: 'https://x.com',
		version: '1.0',
		...overrides,
	});

	test('oEmbed API を omit_script で取得し、本文と投稿者から要約する', async () => {
		const { ctx, received } = await loopback((_req, res) => send(res, oembed(), 'application/json; charset=utf-8'));

		const summary = await twitter.summarize(createPluginContext(ctx, new URL('https://twitter.com/someone/status/1234567890/photo/1?s=20')));

		expect(summary).toEqual({
			title: 'Developers (@XDevelopers)',
			icon: 'https://abs.twimg.com/favicons/twitter.3.ico',
			description: '1 行目 & #tag\n\n3 行目 pic.x.com/abc',
			thumbnail: null,
			thumbnailStyle: null,
			player: { url: null, width: null, height: null, allow: [] },
			sitename: 'X',
			activityPub: null,
			fediverseCreator: null,
		});
		expect(received).toHaveLength(1);
		expect(received[0]).toMatchObject({ method: 'GET', host: 'publish.x.com' });
		const query = new URL(received[0].url, 'https://publish.x.com').searchParams;

		expect(new URL(received[0].url, 'https://publish.x.com').pathname).toBe('/oembed');
		expect(query.get('url')).toBe('https://x.com/i/status/1234567890');
		expect(query.get('omit_script')).toBe('true');
		expect(query.get('dnt')).toBe('true');
		expect(received[0].headers['user-agent']).toBe(ctx.options.userAgent);
	});

	test('本文は 300 文字で切る', async () => {
		const html = `<blockquote class="twitter-tweet"><p>${'あ'.repeat(310)}</p>&mdash; A (@a)</blockquote>`;
		const { ctx } = await loopback((_req, res) => send(res, oembed({ html }), 'application/json'));

		const summary = await twitter.summarize(createPluginContext(ctx, new URL('https://x.com/a/status/1')));

		expect(summary?.description).toBe('あ'.repeat(300) + '...');
	});

	test('投稿者の名前や URL、本文、provider_name がなくても欠けたまま要約する', async () => {
		const { ctx } = await loopback((_req, res) => send(res, JSON.stringify({ html: '<blockquote class="twitter-tweet"><p></p></blockquote>' }), 'application/json'));

		const summary = await twitter.summarize(createPluginContext(ctx, new URL('https://x.com/a/status/1')));

		expect(summary).toMatchObject({ title: null, description: null, sitename: 'X' });
	});

	test.each([
		['author_name だけ', { author_url: 'not a url' }, 'Developers'],
		['author_url だけ', { author_name: ' ' }, '@XDevelopers'],
	])('%s なら title はそれだけ', async (_label, overrides, title) => {
		const { ctx } = await loopback((_req, res) => send(res, oembed(overrides), 'application/json'));

		const summary = await twitter.summarize(createPluginContext(ctx, new URL('https://x.com/a/status/1')));

		expect(summary?.title).toBe(title);
	});

	test.each([
		['html がない', JSON.stringify({ author_name: 'A' })],
		['オブジェクトでない', 'null'],
	])('%s なら fetch failed', async (_label, body) => {
		const { ctx } = await loopback((_req, res) => send(res, body, 'application/json'));

		await expect(twitter.summarize(createPluginContext(ctx, new URL('https://x.com/a/status/1')))).rejects.toThrow('fetch failed');
	});

	test('削除された投稿など、oEmbed API が 404 なら StatusError', async () => {
		const { ctx } = await loopback((_req, res) => res.writeHead(404).end());

		await expect(twitter.summarize(createPluginContext(ctx, new URL('https://x.com/a/status/1')))).rejects.toBeInstanceOf(StatusError);
	});
});

describe('defineSummalyPlugin', () => {
	const summarize = async () => null;

	test('name、test()、summarize() を持つ凍結したプラグインを返す', () => {
		const plugin = defineSummalyPlugin({ name: 'example', test: url => url.hostname === 'example.com', summarize });

		expect(plugin.name).toBe('example');
		expect(plugin.test(new URL('https://example.com/'))).toBe(true);
		expect(plugin.test(new URL('https://example.org/'))).toBe(false);
		expect(Object.isFrozen(plugin)).toBe(true);
		expect(isSummalyPlugin(plugin)).toBe(true);
		expect(isSummalyPlugin({ name: 'plain', test: () => true, summarize })).toBe(false);
	});

	test('transform() だけ、summarize() と transform() の両方を持つプラグインも作れる。持たないものはキーごとない', () => {
		const transform = async (summary: Summary) => summary;
		const transformOnly = defineSummalyPlugin({ name: 'transform-only', test: () => true, transform });
		const both = defineSummalyPlugin({ name: 'both', test: () => true, summarize, transform });

		expect(transformOnly.transform).toBe(transform);
		expect('summarize' in transformOnly).toBe(false);
		expect(both.summarize).toBe(summarize);
		expect(both.transform).toBe(transform);
		expect('transform' in defineSummalyPlugin({ name: 'summarize-only', test: () => true, summarize })).toBe(false);
	});

	const invalid: [string, unknown, string][] = [
		['name が空', { name: '', test: () => true, summarize }, 'non-empty name'],
		['name が summaly: で始まる', { name: 'summaly:mine', test: () => true, summarize }, 'reserved'],
		['test() がない', { name: 'x', summarize }, 'needs test()'],
		['summarize() も transform() もない', { name: 'x', test: () => true }, 'needs summarize() or transform()'],
		['summarize が関数でない', { name: 'x', test: () => true, summarize: 'no' }, 'must be functions'],
		['transform が関数でない', { name: 'x', test: () => true, summarize, transform: {} }, 'must be functions'],
		['オブジェクトでない', null, 'takes an object'],
	];

	test.each(invalid)('%s なら TypeError', (_label, definition, message) => {
		expect(() => defineSummalyPlugin(definition as unknown as SummalyPluginDefinition)).toThrow(TypeError);
		expect(() => defineSummalyPlugin(definition as unknown as SummalyPluginDefinition)).toThrow(message);
	});
});

describe('プラグインの ctx', () => {
	test('fetch は ctx の transport を通り、相対 URL は ctx.url を基準にし、User-Agent は変えられない', async () => {
		const { ctx, received } = await loopback((_req, res) => send(res, '{"ok":true}', 'application/json'));
		const pluginCtx = createPluginContext(ctx, new URL('https://api.example/items/1'));

		const res = await pluginCtx.fetch('../list?x=1', { headers: { 'User-Agent': 'other', 'X-Test': 'yes' } });

		expect(res.status).toBe(200);
		expect(res.url).toBe('https://api.example/list?x=1');
		expect(res.text()).toBe('{"ok":true}');
		expect(res.json()).toEqual({ ok: true });
		expect(received).toHaveLength(1);
		expect(received[0]).toMatchObject({ method: 'GET', host: 'api.example', url: '/list?x=1' });
		expect(received[0].headers['user-agent']).toBe(ctx.options.userAgent);
		expect(received[0].headers['x-test']).toBe('yes');
	});

	test('fetch は成功以外のステータスで StatusError を投げる', async () => {
		const { ctx } = await loopback((_req, res) => res.writeHead(404).end());

		await expect(createPluginContext(ctx, new URL('https://api.example/')).fetch('/missing')).rejects.toThrow(StatusError);
	});

	test('fetchPage は HTML 以外を拒否し、followRedirects と contentLengthRequired だけをその取得で変えられる', async () => {
		const { ctx } = await loopback((req, res) => {
			if (req.url === '/old') {
				res.writeHead(301, { location: '/new' }).end();
			} else if (req.url === '/json') {
				send(res, '{}', 'application/json');
			} else {
				// No content-length
				res.writeHead(200, { 'content-type': 'text/html' });
				res.end('<html><head><title>New</title></head></html>');
			}
		}, { followRedirects: false, contentLengthRequired: true });
		const pluginCtx = createPluginContext(ctx, new URL('https://site.example/old'));

		await expect(pluginCtx.fetchPage('/new')).rejects.toThrow('content-length required');
		// Not following redirects, the 301 itself is the response, and it is not HTML.
		await expect(pluginCtx.fetchPage('/old', { contentLengthRequired: false })).rejects.toThrow('Rejected by type filter');

		const page = await pluginCtx.fetchPage('/old', { followRedirects: true, contentLengthRequired: false });

		expect(page.url.href).toBe('https://site.example/old');
		expect(page.finalUrl.href).toBe('https://site.example/new');
		expect(page.html).toContain('<title>New</title>');
		await expect(pluginCtx.fetchPage('/json', { contentLengthRequired: false })).rejects.toThrow('Rejected by type filter');
	});

	test('summarizePage は page.url を基準に、general は既定で ctx.url を汎用の規則で要約する', async () => {
		const html = '<html><head><title>T</title><link rel="icon" href="/fav.ico"></head></html>';
		const { ctx } = await loopback((req, res) => {
			if (req.method === 'HEAD') {
				res.writeHead(200).end();
			} else {
				send(res, html, 'text/html');
			}
		});
		const { fetchPage, summarizePage, general } = createPluginContext(ctx, new URL('https://site.example/a'));

		const fromPage = await summarizePage(await fetchPage('/a'));
		const fromGeneral = await general();

		expect(fromPage).toMatchObject({ title: 'T', sitename: 'site.example', icon: 'https://site.example/fav.ico' });
		expect(fromGeneral).toEqual(fromPage);
	});

	test('options は既定値を埋めた読み取り専用の値', async () => {
		const { ctx } = await loopback((_req, res) => res.writeHead(404).end(), { lang: 'ja-JP', userAgent: 'ua' });
		const { options } = createPluginContext(ctx, new URL('https://site.example/'));

		expect(options).toEqual({
			lang: 'ja-JP',
			userAgent: 'ua',
			followRedirects: true,
			responseTimeout: 20000,
			operationTimeout: 60000,
			contentLengthLimit: 10 * 1024 * 1024,
			contentLengthRequired: false,
		});
		expect(Object.isFrozen(options)).toBe(true);
	});
});
