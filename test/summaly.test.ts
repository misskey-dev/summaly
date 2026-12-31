import { readFileSync } from 'node:fs';
import http, { Agent as httpAgent } from 'node:http';
import { Agent as httpsAgent } from 'node:https';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createSummaly } from '@/index.js';
import { StatusError } from '@/http/status-error.js';
import { defineSummalyPlugin, type SummalyPlugin, type SummalyPluginOptions, type SummalyPluginResult, type Summary } from '@/plugin/index.js';
import { DEFAULT_BOT_UA } from '@/version.js';
import { loopbackAgents } from './helpers/loopback-agent.js';
import { startTestServer, type TestServer } from './helpers/test-server.js';

/** These tests serve different content at the same URL, so results must not be cached across calls. */
const summaly = createSummaly({ cache: false });

/** Lets the tests reach their loopback servers without SUMMALY_ALLOW_PRIVATE_IP, which only its own tests set. */
const allowedPrivateNetworks = ['127.0.0.0/8', '::1/128'];

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

const servers: TestServer[] = [];
const cleanups: (() => void)[] = [];
const ALLOW_PRIVATE_IP_VARS = ['SUMMALY_ALLOW_PRIVATE_IP'] as const;
const originalAllowPrivateIp = ALLOW_PRIVATE_IP_VARS.map(name => [name, process.env[name]] as const);

beforeEach(() => {
	for (const name of ALLOW_PRIVATE_IP_VARS) {
		delete process.env[name];
	}
});

afterEach(async () => {
	for (const [name, value] of originalAllowPrivateIp) {
		if (value === undefined) {
			delete process.env[name];
		} else {
			process.env[name] = value;
		}
	}
	for (const cleanup of cleanups.splice(0)) {
		cleanup();
	}
	await Promise.all(servers.splice(0).map(s => s.close()));
});

/** Starts a test server on an ephemeral port and returns its origin such as `http://127.0.0.1:12345`. */
async function serve(handler: Handler, host?: string): Promise<string> {
	const server = await startTestServer(handler, host);

	servers.push(server);

	return server.url.replace(/\/$/, '');
}

function fixture(path: string): Buffer {
	return readFileSync(new URL(`./fixtures/${path}`, import.meta.url));
}

/** `/` (GET and HEAD) gets `handler`, anything else is 404. */
function onlyRoot(handler: Handler): Handler {
	return (req, res) => {
		if (new URL(req.url ?? '/', 'http://localhost').pathname === '/') {
			handler(req, res);
		} else {
			res.writeHead(404).end();
		}
	};
}

function sendWithLength(res: http.ServerResponse, content: Buffer) {
	res.writeHead(200, { 'content-length': content.byteLength, 'content-type': 'text/html' });
	res.end(content);
}

/** Sends the body without content-length (chunked). */
function sendStream(res: http.ServerResponse, chunks: Buffer[]) {
	res.writeHead(200, { 'content-type': 'text/html' });
	for (const chunk of chunks) {
		res.write(chunk);
	}
	res.end();
}

/** An agent that records the port of every connection it opens. */
function hookedAgent(): { agent: http.Agent; ports: number[] } {
	const agent = new http.Agent();
	const ports: number[] = [];
	const original = agent.createConnection.bind(agent);

	agent.createConnection = ((...args: Parameters<typeof original>) => {
		ports.push(Number(args[0].port));

		return original(...args);
	}) as typeof agent.createConnection;
	cleanups.push(() => agent.destroy());

	return { agent, ports };
}

describe('network tests', () => {
	test('Should block localhost by default', async () => {
		const content = fixture('htmls/basic.html');
		const host = await serve((_req, res) => sendWithLength(res, content));

		const summary = await summaly(host).catch((e: StatusError) => e);

		if (summary instanceof StatusError) {
			expect(summary.name).toBe('StatusError');
			expect(summary.statusCode).toBe(400);
			expect(summary.message).toContain('Private IP rejected');
		} else {
			expect(summary).toBeInstanceOf(StatusError);
		}
	});
});

describe('local tests', () => {
	describe('Private IP blocking', () => {
		let host: string;

		beforeEach(async () => {
			process.env.SUMMALY_ALLOW_PRIVATE_IP = 'false';
			const content = fixture('htmls/og-title.html');

			host = await serve((_req, res) => sendWithLength(res, content));
		});

		test('private ipなサーバーの情報を取得できない', async () => {
			const summary = await summaly(host).catch((e: StatusError) => e);

			if (summary instanceof StatusError) {
				expect(summary.name).toBe('StatusError');
			} else {
				expect(summary).toBeInstanceOf(StatusError);
			}
		});

		test('agentが指定されている場合はprivate ipを許可', async () => {
			const agent = {
				http: new httpAgent({ keepAlive: true }),
				https: new httpsAgent({ keepAlive: true }),
			};

			cleanups.push(() => {
				agent.http.destroy();
				agent.https.destroy();
			});
			const summary = await summaly(host, { agent });

			expect(summary.title).toBe('Strawberry Pasta');
		});

		test('agentが空のオブジェクトの場合はprivate ipを許可しない', async () => {
			const summary = await summaly(host, { agent: {} }).catch((e: StatusError) => e);

			if (summary instanceof StatusError) {
				expect(summary.name).toBe('StatusError');
			} else {
				expect(summary).toBeInstanceOf(StatusError);
			}
		});
	});

	describe('UserAgent', () => {
		test('UA設定が反映されていること', async () => {
			const content = fixture('htmls/basic.html');
			let ua: string | undefined = undefined;

			const host = await serve(onlyRoot((req, res) => {
				ua = req.headers['user-agent'];
				sendWithLength(res, content);
			}));

			await summaly(host, { userAgent: 'test-ua', allowedPrivateNetworks });

			expect(ua).toBe('test-ua');
		});
	});

	describe('options', () => {
		test('指定したオプションが以降の呼び出しに引き継がれないこと', async () => {
			const content = fixture('htmls/basic.html');

			const host = await serve(onlyRoot((_req, res) => sendWithLength(res, content)));

			await expect(summaly(host, { contentLengthLimit: content.byteLength - 1, userAgent: 'test-ua', allowedPrivateNetworks })).rejects.toThrow();
			expect(await summaly(host, { allowedPrivateNetworks })).toBeDefined();
		});
	});

	describe('content-length limit', () => {
		test('content-lengthの上限以内であればエラーが起こらないこと', async () => {
			const content = fixture('htmls/basic.html');
			const host = await serve(onlyRoot((_req, res) => sendWithLength(res, content)));

			expect(await summaly(host, { contentLengthLimit: content.byteLength, allowedPrivateNetworks })).toBeDefined();
		});

		test('content-lengthの上限を超えているとエラーになる事', async () => {
			const content = fixture('htmls/basic.html');
			const host = await serve(onlyRoot((_req, res) => sendWithLength(res, content)));

			await expect(summaly(host, { contentLengthLimit: content.byteLength - 1, allowedPrivateNetworks })).rejects.toThrow();
		});

		test('content-lengthなしのストリーム受信中に上限を超えるとエラーになること', async () => {
			const chunk = Buffer.alloc(32, 'a');
			const host = await serve(onlyRoot((_req, res) => sendStream(res, [chunk, chunk])));

			await expect(summaly(host, { contentLengthLimit: 16, allowedPrivateNetworks })).rejects.toThrow(/maxSize exceeded \(\d+ > 16\) on response/);
		});
	});

	describe('content-length required', () => {
		test('[オプション有効化時] content-lengthが返された場合はエラーとならないこと', async () => {
			const content = fixture('htmls/basic.html');
			const host = await serve(onlyRoot((_req, res) => sendWithLength(res, content)));

			expect(await summaly(host, { contentLengthRequired: true, contentLengthLimit: content.byteLength, allowedPrivateNetworks })).toBeDefined();
		});

		test('[オプション有効化時] content-lengthが返されない場合はエラーとなること', async () => {
			const content = fixture('htmls/basic.html');
			const host = await serve(onlyRoot((_req, res) => sendStream(res, [content])));

			await expect(summaly(host, { contentLengthRequired: true, allowedPrivateNetworks })).rejects.toThrow();
		});

		test('[オプション無効化時] content-lengthが返された場合はエラーとならないこと', async () => {
			const content = fixture('htmls/basic.html');
			const host = await serve(onlyRoot((_req, res) => sendWithLength(res, content)));

			expect(await summaly(host, { contentLengthRequired: false, contentLengthLimit: content.byteLength, allowedPrivateNetworks })).toBeDefined();
		});

		test('[オプション無効化時] content-lengthが返されなくてもエラーとならないこと', async () => {
			const content = fixture('htmls/basic.html');
			const host = await serve(onlyRoot((_req, res) => sendStream(res, [content])));

			expect(await summaly(host, { contentLengthRequired: false, allowedPrivateNetworks })).toBeDefined();
		});
	});
});

describe('プライベート IP の扱いとプロバイダ', () => {
	test('SUMMALY_ALLOW_PRIVATE_IP=true なら allowedPrivateNetworks や agent なしでもローカルサーバーを要約できる', async () => {
		// The top-level afterEach restores the original value.
		process.env.SUMMALY_ALLOW_PRIVATE_IP = 'true';
		const content = fixture('htmls/og-title.html');
		const host = await serve((_req, res) => sendWithLength(res, content));

		const summary = await summaly(host);

		expect(summary.title).toBe('Strawberry Pasta');
	});

	test('Amazon のページ取得は followRedirects: false / contentLengthRequired: true を指定してもリダイレクトに従い content-length を要求しない', async () => {
		const page = fixture('amazon.html');
		const requests: string[] = [];
		const server = await serve((req, res) => {
			requests.push(`${req.method} ${req.headers.host}${req.url}`);
			if (req.url === '/dp/OLD') {
				res.writeHead(301, { location: '/dp/B000000000' });
				res.end();
			} else if (req.url === '/dp/B000000000') {
				sendStream(res, [page]);
			} else {
				res.writeHead(404).end();
			}
		});
		const agents = loopbackAgents(Number(new URL(server).port));

		cleanups.push(() => agents.destroy());

		const summary = await summaly('https://www.amazon.co.jp/dp/OLD', {
			followRedirects: false,
			contentLengthRequired: true,
			agent: { http: agents.http, https: agents.https },
		});

		expect(summary).toMatchObject({
			title: 'KISS 原則の本',
			sitename: 'Amazon',
			url: 'https://www.amazon.co.jp/dp/OLD',
		});
		expect(requests).toEqual(['GET www.amazon.co.jp/dp/OLD', 'GET www.amazon.co.jp/dp/B000000000']);
	});

	test('設定の違う agent を並行に渡しても互いに干渉しない', async () => {
		const pageA = Buffer.from('<html><head><title>A</title></head></html>');
		const pageB = Buffer.from('<html><head><title>B</title></head></html>');
		const hostA = await serve(onlyRoot((_req, res) => sendWithLength(res, pageA)));
		const hostB = await serve(onlyRoot((_req, res) => sendWithLength(res, pageB)));
		const portA = Number(new URL(hostA).port);
		const portB = Number(new URL(hostB).port);
		const a = hookedAgent();
		const b = hookedAgent();

		const [summaryA, summaryB] = await Promise.all([
			summaly(hostA, { agent: { http: a.agent }, userAgent: 'ua-a' }),
			summaly(hostB, { agent: { http: b.agent }, userAgent: 'ua-b' }),
		]);

		expect(summaryA.title).toBe('A');
		expect(summaryB.title).toBe('B');
		// GET (page) and HEAD (/favicon.ico) each went through the caller's own agent only.
		expect(a.ports.length).toBeGreaterThanOrEqual(2);
		expect(b.ports.length).toBeGreaterThanOrEqual(2);
		expect(a.ports.every(port => port === portA)).toBe(true);
		expect(b.ports.every(port => port === portB)).toBe(true);
	});

	/** An origin on 127.0.0.2 that redirects `/` to `target` (for `method` only, if given); skips where 127.0.0.2 is missing. */
	async function redirectingTo(target: string, skip: (note: string) => void, method?: string): Promise<{ origin: string; methods: string[] }> {
		const methods: string[] = [];
		const origin = await serve((req, res) => {
			methods.push(`${req.method} ${req.url}`);
			if (req.url === '/' && (method === undefined || req.method === method)) {
				res.writeHead(302, { location: `${target}/` });
				res.end();
			} else if (req.url === '/') {
				sendWithLength(res, Buffer.from('<html><head><title>origin</title></head></html>'));
			} else {
				res.writeHead(404).end();
			}
		}, '127.0.0.2').catch((e: NodeJS.ErrnoException) => {
			if (e.code === 'EADDRNOTAVAIL') {
				skip('cannot bind 127.0.0.2 on this host (e.g. macOS has no 127.0.0.0/8 loopback aliases); covered on Linux CI');
			}
			throw e;
		});

		return { origin, methods };
	}

	test('ページの GET のリダイレクト先がプライベート IP なら、接続する前に拒否する', async ({ skip }) => {
		let targetHits = 0;
		const target = await serve((_req, res) => {
			targetHits++;
			sendWithLength(res, Buffer.from('<html><head><title>secret</title></head></html>'));
		}, '127.0.0.1');
		const { origin, methods } = await redirectingTo(target, skip);

		const e = await summaly(`${origin}/`, { allowedPrivateNetworks: ['127.0.0.2/32'] }).catch((e: unknown) => e);

		expect(e).toBeInstanceOf(StatusError);
		expect((e as StatusError).message).toBe('Private IP rejected 127.0.0.1');
		expect(methods).toEqual(['GET /']);
		expect(targetHits).toBe(0);
	});

	test('最終 URL 解決の HEAD もリダイレクト先がプライベート IP なら拒否され、元の URL のままプラグインに渡る', async ({ skip }) => {
		let targetHits = 0;
		const target = await serve((_req, res) => {
			targetHits++;
			res.end();
		}, '127.0.0.1');
		const { origin, methods } = await redirectingTo(target, skip, 'HEAD');
		const urls: string[] = [];
		// A plugin for the origin's URLs, so the final URL is resolved with a HEAD.
		const plugin = defineSummalyPlugin({
			name: 'origin',
			test: url => url.hostname === '127.0.0.2',
			summarize: async ({ url }) => {
				urls.push(url.href);

				return { title: 'plugin' };
			},
		});

		const summary = await summaly(`${origin}/`, { plugins: [plugin], allowedPrivateNetworks: ['127.0.0.2/32'] });

		// The HEAD's redirect to 127.0.0.1 is rejected before connecting, so the original URL is used (as on any HEAD failure).
		expect(methods).toEqual(['HEAD /']);
		expect(targetHits).toBe(0);
		expect(summary.url).toBe(`${origin}/`);
		expect(urls).toEqual([`${origin}/`]);
	});

	test('既定 UA は DEFAULT_BOT_UA', async () => {
		const content = fixture('htmls/basic.html');
		const uas: (string | undefined)[] = [];
		const page = onlyRoot((_req, res) => sendWithLength(res, content));
		const host = await serve((req, res) => {
			uas.push(req.headers['user-agent']);
			page(req, res);
		});

		await summaly(host, { allowedPrivateNetworks });

		expect(DEFAULT_BOT_UA).toMatch(/^SummalyBot\//);
		// The page GET and the favicon HEAD.
		expect(uas.length).toBeGreaterThanOrEqual(2);
		expect(uas.every(ua => ua === DEFAULT_BOT_UA)).toBe(true);
	});

	test('カスタムプラグインは組み込みより先に試され、リダイレクト後の URL と既定値を埋めた options を受け取る', async () => {
		const calls: { url: string; options: SummalyPluginOptions }[] = [];
		const plugin = defineSummalyPlugin({
			name: 'catch-all',
			test: () => true,
			summarize: async ({ url, options }) => {
				calls.push({ url: url.href, options });

				return { title: 'from plugin' };
			},
		});
		const host = await serve(onlyRoot((_req, res) => sendWithLength(res, Buffer.from('<html></html>'))));

		const custom = await summaly(host, { plugins: [plugin], lang: 'not a valid lang!', allowedPrivateNetworks });

		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe(`${host}/`);
		expect(calls[0].options).toMatchObject({ lang: null, userAgent: DEFAULT_BOT_UA, followRedirects: true, contentLengthRequired: false });
		expect(custom).toEqual({
			title: 'from plugin',
			icon: null,
			description: null,
			thumbnail: null,
			thumbnailStyle: null,
			sitename: null,
			player: { url: null, width: null, height: null, allow: [] },
			sensitive: false,
			activityPub: null,
			fediverseCreator: null,
			url: `${host}/`,
		});

		// A URL a built-in plugin would take goes to the caller's plugin first.
		const agents = loopbackAgents(Number(new URL(host).port));

		cleanups.push(() => agents.destroy());
		const taken = await summaly('https://ja.wikipedia.org/wiki/Wiki', { plugins: [plugin], followRedirects: false, agent: { http: agents.http, https: agents.https } });

		expect(taken.title).toBe('from plugin');
		expect(calls).toHaveLength(2);
	});

	test('どのカスタムプラグインにも合わない URL は組み込みのプラグインが要約する', async () => {
		const plugin = defineSummalyPlugin({ name: 'example-only', test: url => url.hostname === 'example.com', summarize: async () => ({ title: 'x' }) });
		const wikiBody = Buffer.from(JSON.stringify({ query: { pages: { 1: { title: 'Wiki', extract: 'text' } } } }));
		const wiki = await serve((_req, res) => {
			res.writeHead(200, { 'content-type': 'application/json', 'content-length': wikiBody.byteLength });
			res.end(wikiBody);
		});
		const agents = loopbackAgents(Number(new URL(wiki).port));

		cleanups.push(() => agents.destroy());
		const builtin = await summaly('https://ja.wikipedia.org/wiki/Wiki', { plugins: [plugin], agent: { http: agents.http, https: agents.https } });

		expect(builtin).toMatchObject({ title: 'Wiki', description: 'text', sitename: 'Wikipedia', sensitive: false, url: 'https://ja.wikipedia.org/wiki/Wiki' });
	});

	test('プラグインが null を返したら、汎用の規則で要約する', async () => {
		let called = 0;
		const plugin = defineSummalyPlugin({
			name: 'pass',
			test: () => true,
			summarize: async () => {
				called++;

				return null;
			},
		});
		const host = await serve(onlyRoot((_req, res) => sendWithLength(res, fixture('htmls/og-title.html'))));

		const summary = await summaly(host, { plugins: [plugin], allowedPrivateNetworks });

		expect(called).toBe(1);
		expect(summary.title).toBe('Strawberry Pasta');
	});

	test('プラグインが返さなかったフィールドは補い、返したフィールドはそのまま残す', async () => {
		const plugin = defineSummalyPlugin({
			name: 'partial',
			test: () => true,
			summarize: async () => ({ title: 't', sensitive: true, player: { url: 'https://player.example/', width: 1, height: 2, allow: ['autoplay'] }, extra: 1 } as SummalyPluginResult),
		});
		const host = await serve(onlyRoot((_req, res) => sendWithLength(res, Buffer.from('<html></html>'))));

		const summary = await summaly(host, { plugins: [plugin], followRedirects: false, allowedPrivateNetworks });

		expect(summary).toEqual({
			title: 't',
			icon: null,
			description: null,
			thumbnail: null,
			thumbnailStyle: null,
			sitename: null,
			player: { url: 'https://player.example/', width: 1, height: 2, allow: ['autoplay'] },
			sensitive: true,
			activityPub: null,
			fediverseCreator: null,
			extra: 1,
			url: host,
		});
	});

	test('transform は summarize の結果にも汎用の規則の結果にも、test が合うものすべてを配列の順にかける。transform だけのプラグインは URL を横取りしない', async () => {
		const append = (name: string, suffix: string, test: (url: URL) => boolean = () => true) => defineSummalyPlugin({
			name,
			test,
			transform: async summary => ({ ...summary, title: `${summary.title ?? ''}${suffix}` }),
		});
		const plugins = [append('a', '+a'), append('never', '+never', () => false), append('b', '+b')];

		const host = await serve(onlyRoot((_req, res) => sendWithLength(res, fixture('htmls/og-title.html'))));
		const general = await summaly(host, { plugins, allowedPrivateNetworks });

		expect(general.title).toBe('Strawberry Pasta+a+b');

		// The built-in wikipedia plugin still summarizes, and the transforms apply to its summary.
		const wikiBody = Buffer.from(JSON.stringify({ query: { pages: { 1: { title: 'Wiki', extract: 'text' } } } }));
		const wiki = await serve((_req, res) => {
			res.writeHead(200, { 'content-type': 'application/json', 'content-length': wikiBody.byteLength });
			res.end(wikiBody);
		});
		const agents = loopbackAgents(Number(new URL(wiki).port));

		cleanups.push(() => agents.destroy());
		const builtin = await summaly('https://ja.wikipedia.org/wiki/Wiki', { plugins, followRedirects: false, agent: { http: agents.http, https: agents.https } });

		expect(builtin).toMatchObject({ title: 'Wiki+a+b', sitename: 'Wikipedia' });
	});

	test('summarize と transform の両方を持つプラグインは、自分の要約にも transform をかける', async () => {
		const plugin = defineSummalyPlugin({
			name: 'both',
			test: () => true,
			summarize: async () => ({ title: 'own' }),
			transform: async summary => ({ ...summary, description: `${summary.title ?? ''} transformed` }),
		});
		const host = await serve(onlyRoot((_req, res) => sendWithLength(res, Buffer.from('<html></html>'))));

		const summary = await summaly(host, { plugins: [plugin], followRedirects: false, allowedPrivateNetworks });

		expect(summary).toMatchObject({ title: 'own', description: 'own transformed' });
	});

	test('transform は url と既定値を埋めた options を持つ ctx を受け取り、その結果も足りないフィールドを補って URL を検査する', async () => {
		const calls: { url: string; lang: string | null }[] = [];
		const plugin = defineSummalyPlugin({
			name: 'unsafe',
			test: () => true,
			transform: async (summary, { url, options }) => {
				calls.push({ url: url.href, lang: options.lang });

				return {
					title: summary.title,
					player: { url: 'javascript:alert(1)', width: null, height: null, allow: [] },
					thumbnail: 'javascript:alert(1)',
				} as unknown as Summary;
			},
		});
		const host = await serve(onlyRoot((_req, res) => sendWithLength(res, fixture('htmls/og-title.html'))));

		const summary = await summaly(host, { plugins: [plugin], lang: 'ja-JP', followRedirects: false, allowedPrivateNetworks });

		expect(calls).toEqual([{ url: host + '/', lang: 'ja-JP' }]);
		expect(summary).toEqual({
			title: 'Strawberry Pasta',
			icon: null,
			description: null,
			thumbnail: null,
			thumbnailStyle: null,
			sitename: null,
			player: { url: null, width: null, height: null, allow: [] },
			sensitive: false,
			activityPub: null,
			fediverseCreator: null,
			url: host,
		});
	});

	test('transform が投げたら要約は失敗し、オブジェクト以外を返したら TypeError', async () => {
		const error = new Error('transform failed');
		const throws = defineSummalyPlugin({ name: 'throws', test: () => true, transform: () => Promise.reject(error) });
		const returnsNull = defineSummalyPlugin({ name: 'null', test: () => true, transform: async () => null as unknown as Summary });
		const host = await serve(onlyRoot((_req, res) => sendWithLength(res, Buffer.from('<html></html>'))));

		await expect(summaly(host, { plugins: [throws], followRedirects: false, allowedPrivateNetworks })).rejects.toBe(error);
		await expect(summaly(host, { plugins: [returnsNull], followRedirects: false, allowedPrivateNetworks })).rejects.toThrow('Plugin null: transform() must return a summary');
	});

	describe('YouTube の開始位置 (#99)', () => {
		/** Serves a YouTube watch page whose oEmbed player has no start time, on every host. */
		async function youtubeAgents() {
			const oembed = Buffer.from(JSON.stringify({
				version: '1.0',
				type: 'video',
				width: 200,
				height: 113,
				html: '<iframe width="200" height="113" src="https://www.youtube.com/embed/ID?feature=oembed" allowfullscreen></iframe>',
			}));
			const page = Buffer.from('<html><head><title>Video</title>' +
				'<link rel="alternate" type="application/json+oembed" href="https://www.youtube.com/oembed?format=json&amp;url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DID">' +
				'</head></html>');
			const origin = await serve((req, res) => {
				const path = new URL(req.url ?? '/', 'http://localhost').pathname;

				if (path === '/watch') {
					sendWithLength(res, page);
				} else if (path === '/oembed') {
					res.writeHead(200, { 'content-type': 'application/json', 'content-length': oembed.byteLength });
					res.end(oembed);
				} else {
					res.writeHead(404).end();
				}
			});
			const agents = loopbackAgents(Number(new URL(origin).port));

			cleanups.push(() => agents.destroy());

			return { http: agents.http, https: agents.https };
		}

		test('t を埋め込みプレイヤーの start に引き継ぎ、t がなければ変えない', async () => {
			const agent = await youtubeAgents();

			const withTime = await summaly('https://www.youtube.com/watch?v=ID&t=1m5s', { agent });
			const without = await summaly('https://www.youtube.com/watch?v=ID', { agent });

			expect(withTime.player).toEqual({ url: 'https://www.youtube.com/embed/ID?feature=oembed&start=65', width: 200, height: 113, allow: ['fullscreen'] });
			expect(withTime.url).toBe('https://www.youtube.com/watch?v=ID&t=1m5s');
			expect(without.player.url).toBe('https://www.youtube.com/embed/ID?feature=oembed');
		});

		test('カスタムプラグインが要約しても引き継ぎ、カスタムの transform は組み込みの transform の後に動く', async () => {
			const agent = await youtubeAgents();
			const seen: (string | null)[] = [];
			const summarizer = defineSummalyPlugin({
				name: 'my-youtube',
				test: url => url.hostname === 'www.youtube.com',
				summarize: async ({ general }) => ({ ...await general(), sitename: 'My YouTube' }),
			});
			const observer = defineSummalyPlugin({
				name: 'observer',
				test: () => true,
				transform: async summary => {
					seen.push(summary.player.url);

					return summary;
				},
			});

			const summary = await summaly('https://www.youtube.com/watch?v=ID&t=30', { agent, plugins: [observer, summarizer] });

			expect(summary).toMatchObject({ sitename: 'My YouTube', player: { url: 'https://www.youtube.com/embed/ID?feature=oembed&start=30' } });
			expect(seen).toEqual(['https://www.youtube.com/embed/ID?feature=oembed&start=30']);
		});
	});

	test('プラグインのリクエストにもプライベート IP の遮断が効く', async () => {
		const target = await serve(onlyRoot((_req, res) => sendWithLength(res, Buffer.from('{}'))));
		const plugin = defineSummalyPlugin({
			name: 'fetches-loopback',
			test: url => url.hostname === 'public.example',
			summarize: async ({ fetch }) => {
				await fetch(target);

				return { title: 'reached' };
			},
		});

		await expect(summaly('https://public.example/', { plugins: [plugin], followRedirects: false })).rejects.toThrow(StatusError);
	});

	test('defineSummalyPlugin で作っていないプラグインと、名前が重なるプラグインは TypeError で拒否する', async () => {
		const plain = { name: 'plain', test: () => true, summarize: async () => null };
		const a = defineSummalyPlugin({ name: 'dup', test: () => true, summarize: async () => null });
		const b = defineSummalyPlugin({ name: 'dup', test: () => false, summarize: async () => null });

		await expect(summaly('https://example.com/', { plugins: [plain as unknown as SummalyPlugin] })).rejects.toThrow('defineSummalyPlugin');
		await expect(summaly('https://example.com/', { plugins: [a, b] })).rejects.toThrow('Duplicate plugin name: dup');
		expect(() => createSummaly({ plugins: [a, b] })).toThrow(TypeError);
		expect(() => createSummaly({ plugins: [{ ...a, [Symbol.for('summaly.plugin')]: 2 } as unknown as SummalyPlugin] })).toThrow('another version');
	});
});

describe('最終 URL の解決とページの取得', () => {
	const PAGE = Buffer.from('<html><head><title>page</title></head><body></body></html>');

	/** A plugin for the URLs whose path starts with `prefix`; records the URLs it summarizes. */
	function pathPlugin(prefix: string, result: SummalyPluginResult = { title: 'from plugin' }): { plugin: SummalyPlugin; urls: string[] } {
		const urls: string[] = [];
		const plugin = defineSummalyPlugin({
			name: 'path',
			test: url => url.pathname.startsWith(prefix),
			summarize: async ({ url }) => {
				urls.push(url.href);

				return result;
			},
		});

		return { plugin, urls };
	}

	/** Records `METHOD path` of the page requests (the favicon check is left out) and the connections. */
	async function recordingServer(handler: Handler): Promise<{ host: string; requests: string[]; connections: () => number }> {
		const requests: string[] = [];
		const sockets = new Set<unknown>();
		const host = await serve((req, res) => {
			sockets.add(req.socket);
			if (req.url !== '/favicon.ico') {
				requests.push(`${req.method} ${req.url}`);
			}
			handler(req, res);
		});

		return { host, requests, connections: () => sockets.size };
	}

	/** Redirects `/short*` to `/target*`, and answers anything else with `handler`. */
	function shortUrls(handler: Handler): Handler {
		return (req, res) => {
			if (req.url?.startsWith('/short')) {
				res.writeHead(302, { location: `/target${req.url.slice('/short'.length)}`, 'content-length': 0 }).end();
			} else {
				handler(req, res);
			}
		};
	}

	test('プラグインに当たらない URL は HEAD を送らず、GET でリダイレクトをたどった応答をそのまま要約する', async () => {
		const page = Buffer.from('<html><head><title>page</title><meta property="og:image" content="image.png"></head></html>');
		const { host, requests } = await recordingServer((req, res) => {
			if (req.url === '/') {
				res.writeHead(302, { location: '/dir/page', 'content-length': 0 }).end();
			} else if (req.url === '/dir/page') {
				sendWithLength(res, page);
			} else {
				res.writeHead(404, { 'content-length': 0 }).end();
			}
		});

		const summary = await summaly(`${host}/`, { allowedPrivateNetworks });

		expect(summary.title).toBe('page');
		expect(summary.url).toBe(`${host}/dir/page`);
		// Relative links are resolved against the final URL.
		expect(summary.thumbnail).toBe(`${host}/dir/image.png`);
		expect(requests).toEqual(['GET /', 'GET /dir/page']);
	});

	test('transform だけのプラグインに当たる URL でも HEAD を送らない', async () => {
		const { host, requests } = await recordingServer((_req, res) => sendWithLength(res, PAGE));
		const plugin = defineSummalyPlugin({
			name: 'transform-only',
			test: () => true,
			transform: async summary => ({ ...summary, sitename: 'transformed' }),
		});

		const summary = await summaly(`${host}/`, { plugins: [plugin], allowedPrivateNetworks });

		expect(summary).toMatchObject({ title: 'page', sitename: 'transformed' });
		expect(requests).toEqual(['GET /']);
	});

	test('GET のリダイレクト先がプラグインに当たれば、本文を使わずに最終 URL をプラグインに渡す', async () => {
		const { plugin, urls } = pathPlugin('/target');
		const { host, requests, connections } = await recordingServer(shortUrls((_req, res) => sendWithLength(res, PAGE)));

		const summary = await summaly(`${host}/short-1`, { plugins: [plugin], allowedPrivateNetworks });

		expect(summary).toMatchObject({ title: 'from plugin', url: `${host}/target-1` });
		expect(urls).toEqual([`${host}/target-1`]);
		expect(requests).toEqual(['GET /short-1', 'GET /target-1']);
		// The short body of the dropped response was read to its end, so its connection serves the next summary.
		await summaly(`${host}/short-2`, { plugins: [plugin], allowedPrivateNetworks });
		expect(connections()).toBe(1);
	});

	test('リダイレクト先のプラグインが null を返したら、ページを取得して汎用の規則で要約する', async () => {
		const { plugin, urls } = pathPlugin('/target', null);
		const { host, requests } = await recordingServer(shortUrls((_req, res) => sendWithLength(res, PAGE)));

		const summary = await summaly(`${host}/short`, { plugins: [plugin], allowedPrivateNetworks });

		expect(summary).toMatchObject({ title: 'page', url: `${host}/target` });
		expect(urls).toEqual([`${host}/target`]);
		expect(requests).toEqual(['GET /short', 'GET /target', 'GET /target']);
	});

	test('プラグインに渡す応答の本文が大きいときは、読まずに接続を切る', async () => {
		const { plugin, urls } = pathPlugin('/target');
		const big = Buffer.alloc(1024 * 1024, 'x');
		const { host, connections } = await recordingServer(shortUrls((_req, res) => sendWithLength(res, big)));

		await summaly(`${host}/short-1`, { plugins: [plugin], allowedPrivateNetworks });
		await summaly(`${host}/short-2`, { plugins: [plugin], allowedPrivateNetworks });

		expect(urls).toEqual([`${host}/target-1`, `${host}/target-2`]);
		expect(connections()).toBe(2);
	});

	// The plugin fetches what it needs itself, under its own checks.
	test.each([
		['HTML でなく、大きすぎる', 200, { 'content-type': 'application/pdf', 'content-length': 100 }],
		['2xx でない', 403, { 'content-type': 'text/html', 'content-length': 100 }],
	])('リダイレクト先の応答が%sときも、プラグインに渡す', async (_label, status, headers) => {
		const { plugin, urls } = pathPlugin('/target');
		const { host } = await recordingServer(shortUrls((_req, res) => res.writeHead(status, headers).end(Buffer.alloc(100))));

		const summary = await summaly(`${host}/short`, { plugins: [plugin], allowedPrivateNetworks, contentLengthLimit: 10, contentLengthRequired: true });

		expect(summary.title).toBe('from plugin');
		expect(urls).toEqual([`${host}/target`]);
	});

	test('最終 URL でプラグインを選ぶときに test() が例外を投げたら、その例外で失敗する', async () => {
		const { host } = await recordingServer(shortUrls((_req, res) => sendWithLength(res, PAGE)));
		const plugin = defineSummalyPlugin({
			name: 'throws',
			test: url => {
				if (url.pathname === '/target') {
					throw new Error('test threw');
				}

				return false;
			},
			summarize: async () => null,
		});

		await expect(summaly(`${host}/short`, { plugins: [plugin], allowedPrivateNetworks })).rejects.toThrow('test threw');
	});

	// The body is dropped anyway; reading it is only so the connection can be reused, so running out of time there is no failure.
	test('プラグインに渡す応答の本文を読み切る前に operationTimeout が来ても、プラグインには渡す', async () => {
		const { plugin, urls } = pathPlugin('/target');
		const { host } = await recordingServer(shortUrls((_req, res) => {
			res.writeHead(200, { 'content-type': 'text/html' });
			res.write('<html>');
			// The rest never comes.
		}));
		const summary = await summaly(`${host}/short`, { plugins: [plugin], allowedPrivateNetworks, operationTimeout: 200 });

		expect(summary.title).toBe('from plugin');
		expect(urls).toEqual([`${host}/target`]);
	});

	test('元の URL がプラグインに当たるときは、HEAD で最終 URL を求めてから渡す', async () => {
		const { plugin, urls } = pathPlugin('/p');
		const { host, requests } = await recordingServer((req, res) => {
			if (req.url === '/p') {
				res.writeHead(301, { location: '/p/moved', 'content-length': 0 }).end();
			} else {
				sendWithLength(res, PAGE);
			}
		});

		const summary = await summaly(`${host}/p`, { plugins: [plugin], allowedPrivateNetworks });

		expect(summary.url).toBe(`${host}/p/moved`);
		expect(urls).toEqual([`${host}/p/moved`]);
		expect(requests).toEqual(['HEAD /p', 'HEAD /p/moved']);
	});

	test('プラグインに当たらない URL の GET が失敗したら、同じ URL を取り直さずにエラーにする', async () => {
		const { host, requests } = await recordingServer((_req, res) => res.writeHead(404, { 'content-length': 0 }).end());

		const e = await summaly(`${host}/missing`, { allowedPrivateNetworks }).catch((e: unknown) => e);

		expect(e).toBeInstanceOf(StatusError);
		expect((e as StatusError).statusCode).toBe(404);
		expect(requests).toEqual(['GET /missing']);
	});
});
