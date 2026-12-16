import { Parser } from 'htmlparser2';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { parseHead } from '@/html/head.js';
import { loadDom } from '@/html/dom.js';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('parseHead', () => {
	test('og:title / name=description / link rel=icon を読む', () => {
		const h = parseHead('<html><head><title>T</title><meta property="og:title" content="OG"><meta name="description" content="D"><link rel="icon" type="image/png" href="/i.png"><link rel="stylesheet" href="/a.css"></head><body></body></html>');

		expect(h.title).toBe('T');
		expect(h.meta('property:og:title')).toBe('OG');
		expect(h.meta('name:description')).toBe('D');
		expect(h.meta('name:nothing')).toBeUndefined();
		expect(h.links).toEqual([
			{ rel: 'icon', type: 'image/png', href: '/i.png' },
			{ rel: 'stylesheet', type: null, href: '/a.css' },
		]);
	});

	test('rel のない link も読む（oEmbed の link は type だけのことがある）', () => {
		const h = parseHead('<head><link type="application/json+oembed" href="/oembed.json"><link rel="icon"></head>');

		expect(h.links).toEqual([
			{ rel: null, type: 'application/json+oembed', href: '/oembed.json' },
		]);
	});

	test('同じ meta が複数あれば最初のもの', () => {
		const h = parseHead('<head><meta property="og:title" content="first"><meta property="og:title" content="second"></head>');

		expect(h.meta('property:og:title')).toBe('first');
	});

	test('属性名は大文字小文字を区別せず、値は区別する', () => {
		const h = parseHead('<head><META PROPERTY="og:Title" CONTENT="Abc"></head>');

		expect(h.meta('property:og:Title')).toBe('Abc');
		expect(h.meta('property:og:title')).toBeUndefined();
	});

	test('</head> 以降の meta は読まない', () => {
		const h = parseHead('<head><meta property="og:title" content="in"></head><body><meta property="og:description" content="out"><meta property="og:title" content="body"></body>');

		expect(h.meta('property:og:title')).toBe('in');
		expect(h.meta('property:og:description')).toBeUndefined();
	});

	test('<body> の開始で止まる (</head> がなくても)', () => {
		const h = parseHead('<head><meta name="a" content="1"><body><meta name="b" content="2">');

		expect(h.meta('name:a')).toBe('1');
		expect(h.meta('name:b')).toBeUndefined();
	});

	test('<head> タグのない HTML でも title と meta を読む', () => {
		const h = parseHead('<title>T</title><meta name="description" content="D"><p>x</p>');

		expect(h.title).toBe('T');
		expect(h.meta('name:description')).toBe('D');
	});

	test('<title> が body 側にしかなくても読む', () => {
		const h = parseHead('<head><meta name="a" content="1"></head><body><p>x</p><title>Late</title></body>');

		expect(h.title).toBe('Late');
		expect(h.meta('name:a')).toBe('1');
	});

	test('閉じられていない <title> も読む', () => {
		expect(parseHead('<head><title>Open').title).toBe('Open');
	});

	describe('<svg> / <math> の中の <title> はページの title にしない', () => {
		test('head の中で html の title より前にあっても読まない', () => {
			expect(parseHead('<head><svg><title>Icon</title></svg><title>Page</title></head>').title).toBe('Page');
		});

		test('body 側の html の title より前にあっても読まない', () => {
			expect(parseHead('<head></head><body><svg><title>Icon</title></svg><title>Page</title></body>').title).toBe('Page');
		});

		test('svg の title しかなければ null', () => {
			expect(parseHead('<head></head><body><svg><title>A</title></svg><svg><title>B</title></svg></body>').title).toBeNull();
		});

		test('入れ子の svg や foreignObject の中でも読まず、外側の svg を閉じた後の title は読む', () => {
			const h = parseHead('<body><svg><svg><title>Inner</title></svg><foreignObject><title>FO</title></foreignObject><title>Outer</title></svg><title>Page</title></body>');

			expect(h.title).toBe('Page');
		});

		test('math の中の title も読まない', () => {
			expect(parseHead('<body><math><title>M</title></math><title>Page</title></body>').title).toBe('Page');
		});

		test('自己終了の <svg/> の後の title は読む', () => {
			expect(parseHead('<head><svg/><title>Page</title></head>').title).toBe('Page');
		});

		test('大文字のタグ名でも svg として扱う', () => {
			expect(parseHead('<head><SVG><TITLE>Icon</TITLE></SVG><title>Page</title></head>').title).toBe('Page');
		});

		test('svg の中の meta と link はこれまでどおり読む（ブラウザでも svg を抜けて HTML の要素になる）', () => {
			const h = parseHead('<head><svg><meta property="og:title" content="OG"></svg><link rel="icon" href="/i.png"></head>');

			expect(h.meta('property:og:title')).toBe('OG');
			expect(h.links).toEqual([{ rel: 'icon', type: null, href: '/i.png' }]);
		});
	});

	test('title がどこにもなければ null', () => {
		expect(parseHead('<head></head><body>x</body>').title).toBeNull();
	});

	test('<head> 内の巨大な <script>（1MB）を挟んでも後続の meta を読む', () => {
		const big = 'a'.repeat(1024 * 1024);
		const h = parseHead(`<head><script>var x = "${big}";</script><meta property="og:title" content="after"></head>`);

		expect(h.meta('property:og:title')).toBe('after');
	});

	test('head が終わり title も取れたら、同じチャンクの残り（body）はトークナイズしない', () => {
		const opened = vi.spyOn(Parser.prototype, 'onopentagname');
		// The whole page fits in the first chunk the parser is given.
		const body = '<p>x</p>'.repeat(1000);
		const h = parseHead(`<html><head><title>T</title><meta name="a" content="1"></head><body>${body}</body></html>`);

		expect(h.title).toBe('T');
		expect(h.meta('name:a')).toBe('1');
		// html, head, title, meta, and body (where it stops); none of the <p> tags.
		expect(opened.mock.calls.length).toBeLessThanOrEqual(5);
	});

	test('<body> の開始で止まるときも、その後ろはトークナイズしない', () => {
		const opened = vi.spyOn(Parser.prototype, 'onopentagname');
		const h = parseHead(`<title>T</title><body>${'<p>x</p>'.repeat(1000)}`);

		expect(h.title).toBe('T');
		expect(opened.mock.calls.length).toBeLessThanOrEqual(2);
	});

	test('title が body 側にしかなければ、title が閉じるまで読み、その後ろは読まない', () => {
		const opened = vi.spyOn(Parser.prototype, 'onopentagname');
		const h = parseHead(`<head><meta name="a" content="1"></head><body><p>x</p><title>Late</title>${'<p>y</p>'.repeat(1000)}</body>`);

		expect(h.title).toBe('Late');
		expect(h.meta('name:a')).toBe('1');
		// head, meta, body, p, title
		expect(opened.mock.calls.length).toBeLessThanOrEqual(5);
	});

	test('head の後ろが壊れた巨大なマークアップでも結果は変わらない', () => {
		const head = '<head><title>T</title><meta property="og:title" content="OG"><link rel="icon" href="/i.png"></head>';
		const broken = `<body>${'<div class="a" <p <<!-- <script>'.repeat(50000)}`;
		const plain = parseHead(head);
		const withBroken = parseHead(head + broken);

		expect(withBroken.title).toBe(plain.title);
		expect(withBroken.meta('property:og:title')).toBe('OG');
		expect(withBroken.links).toEqual(plain.links);
	});

	test('入れ子が深すぎるとそこで読むのをやめ、それまでに読んだものを返す', () => {
		const opened = vi.spyOn(Parser.prototype, 'onopentagname');
		// Reading all of it would take quadratic time in htmlparser2's element stack.
		const h = parseHead(`<meta name="a" content="1">${'<b>'.repeat(200_000)}<title>Late</title>`);

		expect(h.meta('name:a')).toBe('1');
		expect(h.title).toBeNull();
		// meta, then <b> up to one past the limit.
		expect(opened.mock.calls.length).toBeLessThanOrEqual(1 + 128 + 1);
	});

	test('上限ちょうどの深さ（128）の title は読み、それより深いものは読まない', () => {
		// The title itself is the 128th open element.
		expect(parseHead(`${'<div>'.repeat(127)}<title>Deep</title>`).title).toBe('Deep');
		expect(parseHead(`${'<div>'.repeat(128)}<title>Deep</title>`).title).toBeNull();
	});

	test('エンティティはデコードしない', () => {
		const h = parseHead('<head><title>A &amp; B</title><meta property="og:title" content="&lt;x&gt; &quot;q&quot;"></head>');

		expect(h.title).toBe('A &amp; B');
		expect(h.meta('property:og:title')).toBe('&lt;x&gt; &quot;q&quot;');
	});
});

describe('loadDom', () => {
	test('cheerio の API を返す', async () => {
		expect((await loadDom('<p id="a">x</p>'))('#a').text()).toBe('x');
	});

	test('cheerio は Amazon 以外のページの要約では読み込まず、loadDom の最初の呼び出しで読み込む', async () => {
		let loads = 0;

		vi.resetModules();
		vi.doMock('cheerio', async importOriginal => {
			loads++;

			return await importOriginal();
		});
		try {
			const { createSummaly } = await import('@/index.js');
			const { startTestServer } = await import('./helpers/test-server.js');
			const page = '<html><head><title>T</title></head></html>';
			const server = await startTestServer((_req, res) => {
				res.writeHead(200, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(page) });
				res.end(page);
			});

			try {
				expect((await createSummaly({ allowedPrivateNetworks: ['127.0.0.0/8'] })(server.url)).title).toBe('T');
			} finally {
				await server.close();
			}
			expect(loads).toBe(0);

			const dom = await import('@/html/dom.js');

			await dom.loadDom('<p></p>');
			expect(loads).toBe(1);
		} finally {
			vi.doUnmock('cheerio');
			vi.resetModules();
		}
	});
});
