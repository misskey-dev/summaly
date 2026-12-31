import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { detect } from 'chardet';
import { decodeHtml, detectEncoding } from '@/http/decode.js';

vi.mock('chardet', async (importOriginal) => {
	const actual = await importOriginal<typeof import('chardet')>();

	return { ...actual, detect: vi.fn(actual.detect) };
});

const detectSpy = vi.mocked(detect);

const SJIS_HTML = readFileSync(new URL('./fixtures/sjis.html', import.meta.url));
const SJIS_TITLE = 'シフトJISで書かれた日本語のページ';

/** The Shift_JIS fixture with its <meta charset> removed, so only byte-level detection can identify it. */
const SJIS_HTML_WITHOUT_META = Buffer.from(SJIS_HTML.toString('latin1').replace('<meta charset="Shift_JIS">', ''), 'latin1');

function ascii(s: string): Buffer {
	return Buffer.from(s, 'latin1');
}

afterEach(() => {
	detectSpy.mockClear();
});

describe('detectEncoding', () => {
	test('BOM がなければ content-type の charset を使い、chardet を呼ばない', () => {
		expect(detectEncoding(SJIS_HTML, 'text/html; charset=euc-jp')).toBe('euc-jp');
		expect(detectSpy).not.toHaveBeenCalled();
	});

	test('BOM を最優先する（content-type より前。HTML の仕様どおり）', () => {
		expect(detectEncoding(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), ascii('<p>a</p>')]), 'text/html; charset=euc-jp')).toBe('utf-8');
		expect(detectEncoding(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<p>a</p>', 'utf16le')]))).toBe('utf-16le');
		expect(detectEncoding(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('<p>a</p>', 'utf16le').swap16()]))).toBe('utf-16be');
		expect(detectSpy).not.toHaveBeenCalled();
	});

	test('<meta charset> を見つけたら chardet を呼ばない', () => {
		expect(detectEncoding(SJIS_HTML)).toBe('shift_jis');
		expect(detectSpy).not.toHaveBeenCalled();
	});

	test('<meta http-equiv="Content-Type" content="...; charset=..."> も読む', () => {
		const html = ascii('<html><head><meta http-equiv="Content-Type" content="text/html; charset=EUC-JP"></head></html>');

		expect(detectEncoding(html)).toBe('euc-jp');
		expect(detectSpy).not.toHaveBeenCalled();
	});

	test('meta が utf-16 系（別名を含む）を名乗っていたら utf-8 として扱う（HTML の仕様どおり）', () => {
		for (const label of ['utf-16', 'UTF-16BE', 'unicode', 'ucs-2', 'csunicode', 'unicodefffe']) {
			expect(detectEncoding(ascii(`<meta charset="${label}">`))).toBe('utf-8');
		}
	});

	test('meta の x-user-defined は windows-1252 として扱う（HTML の仕様どおり）', () => {
		expect(detectEncoding(ascii('<meta charset="x-user-defined">'))).toBe('windows-1252');
	});

	test('ラベルは正規名に揃える', () => {
		expect(detectEncoding(ascii('<meta charset="x-sjis">'))).toBe('shift_jis');
		expect(detectEncoding(SJIS_HTML, 'text/html; charset=Windows-31J')).toBe('shift_jis');
	});

	test('コメントの中の meta や、ほかの属性値の中の charset= は読まない', () => {
		expect(detectEncoding(ascii('<!-- <meta charset="euc-jp"> --><meta charset="utf-8">'))).toBe('utf-8');
		expect(detectEncoding(ascii('<meta name="description" content="Set charset=euc-jp in header"><meta charset="utf-8">'))).toBe('utf-8');
		expect(detectEncoding(ascii('<meta http-equiv="refresh" content="0; charset=euc-jp"><meta charset="utf-8">'))).toBe('utf-8');
	});

	test('解釈できない charset の meta は無視して次の手段に進む', () => {
		expect(detectEncoding(ascii('<meta charset="no-such-charset"><p>hello</p>'))).toBe('utf-8');
	});

	test('先頭 8KB より後ろにある meta は読まない', () => {
		const html = ascii(`<html><head><script>${'x'.repeat(10 * 1024)}</script><meta charset="euc-jp"></head></html>`);

		expect(detectEncoding(html)).toBe('utf-8');
	});

	test('手がかりがなければ chardet で先頭 16KB だけを判定する', () => {
		const large = Buffer.concat([SJIS_HTML_WITHOUT_META, ascii(`<!-- ${'x'.repeat(200 * 1024)} -->`)]);

		expect(detectEncoding(large)).toBe('shift_jis');
		expect(detectSpy).toHaveBeenCalledTimes(1);
		expect(detectSpy.mock.calls[0][0].length).toBeLessThanOrEqual(16 * 1024);
	});

	test('先頭 16KB が ASCII だけでも、後ろに UTF-8 があれば utf-8 として読む', () => {
		const html = Buffer.from(`<html><head><style>${'a{b:c}'.repeat(3000)}</style></head><body><p>日本語の本文</p></body></html>`);

		expect(detectEncoding(html)).toBe('utf-8');
		expect(decodeHtml(html)).toContain('日本語の本文');
	});

	test('先頭 16KB が ASCII だけで、後ろが UTF-8 でなければ全体で判定し直す', () => {
		const html = Buffer.concat([ascii(`<html><head><style>${'a{b:c}'.repeat(3000)}</style></head>`), SJIS_HTML_WITHOUT_META]);

		expect(decodeHtml(html)).toContain(SJIS_TITLE);
	});

	test('何もわからなければ utf-8', () => {
		expect(detectEncoding(Buffer.alloc(0))).toBe('utf-8');
	});

	test('先頭 16KB が ASCII だけなら、chardet の答えに頼らず全体で判定し直す', () => {
		// chardet calls an ASCII-only sample like this one ISO-8859-1, which would garble the Shift_JIS title after it.
		const html = Buffer.concat([ascii(`<html><head><script>${'var x = 1;\n'.repeat(1800)}</script>`), SJIS_HTML_WITHOUT_META]);

		expect(decodeHtml(html)).toContain(SJIS_TITLE);
		// Only the whole body was given to chardet, not the ASCII-only sample.
		expect(detectSpy).toHaveBeenCalledTimes(1);
		expect(detectSpy.mock.calls[0][0].length).toBe(html.length);
	});

	test('ASCII だけのページは chardet を呼ばずに utf-8 として読む', () => {
		expect(detectEncoding(ascii('<html><head><title>plain</title></head></html>'))).toBe('utf-8');
		expect(detectSpy).not.toHaveBeenCalled();
	});

	test('ANSI カラーコードが後方にあっても UTF-8 の日本語を保持する', () => {
		const html = Buffer.from('<style>' + 'a{b:c}'.repeat(3000) + '</style><title>日本語</title><pre>\x1b[31m' +
			'the '.repeat(5000) + '\x1b[0m</pre>');

		expect(decodeHtml(html)).toContain('<title>日本語</title>');
		expect(detectSpy).not.toHaveBeenCalled();
	});

	test('ANSI の ESC だけで UTF-8 でなければ本文全体で判定する', () => {
		const html = Buffer.concat([ascii('\x1b[31m' + ' '.repeat(18000)), SJIS_HTML_WITHOUT_META]);

		expect(decodeHtml(html)).toContain(SJIS_TITLE);
		expect(detectSpy.mock.calls[0][0].length).toBe(html.length);
	});

	test('ANSI の ESC を読み飛ばし、後続の ISO-2022-JP の切り替えを探す', () => {
		const html = ascii('\x1b[0m' + ' '.repeat(18000) + '<title>\x1b$BF|K\\8l$N%?%$%H%k!V%F%9%H!W\x1b(B</title>');

		// ANSI is invalid in a strict ISO-2022-JP stream. Check where detection starts.
		expect(detectEncoding(html)).toBe('iso-2022-jp');
		expect(detectSpy.mock.calls[0][0].subarray(0, 3)).toEqual(ascii('\x1b$B'));
	});

	test.each([0, 16364, 18000])('先頭に ASCII が %d バイトある ISO-2022-JP（7 ビット）も判定できる', padding => {
		const html = ascii(' '.repeat(padding) + '<html><head><title>\x1b$BF|K\\8l$N%?%$%H%k!V%F%9%H!W\x1b(B</title></head></html>');

		expect(detectEncoding(html)).toBe('iso-2022-jp');
		expect(decodeHtml(html)).toContain('日本語のタイトル「テスト」');
		expect(detectSpy.mock.calls[0][0].length).toBeLessThanOrEqual(16 * 1024);
	});
});

describe('誤った宣言', () => {
	test('content-type が UTF-8 でも本文が UTF-8 として正しくなければ、meta や chardet で判定する', () => {
		expect(decodeHtml(SJIS_HTML, 'text/html; charset=UTF-8')).toContain(SJIS_TITLE);
		expect(decodeHtml(SJIS_HTML_WITHOUT_META, 'text/html; charset=UTF-8')).toContain(SJIS_TITLE);
	});

	test('meta が UTF-8 でも本文が UTF-8 として正しくなければ、chardet で判定する', () => {
		const html = Buffer.from(SJIS_HTML.toString('latin1').replace('<meta charset="Shift_JIS">', '<meta charset="utf-8">'), 'latin1');

		expect(decodeHtml(html)).toContain(SJIS_TITLE);
	});

	test('正しい UTF-8 の宣言はそのまま使い、chardet を呼ばない', () => {
		const html = Buffer.from('<html><head><title>日本語</title></head></html>');

		expect(decodeHtml(html, 'text/html; charset=utf-8')).toContain('日本語');
		expect(decodeHtml(Buffer.from('<meta charset="utf-8"><title>日本語</title>'))).toContain('日本語');
		expect(detectSpy).not.toHaveBeenCalled();
	});

	test('content-type の ISO-8859-1（サーバーの既定値）より、ページの meta を優先する', () => {
		expect(detectEncoding(SJIS_HTML, 'text/html; charset=ISO-8859-1')).toBe('shift_jis');
		expect(decodeHtml(SJIS_HTML, 'text/html; charset=ISO-8859-1')).toContain(SJIS_TITLE);
	});

	test('content-type の ISO-8859-1 は、meta がなければ chardet の後に使う', () => {
		expect(decodeHtml(SJIS_HTML_WITHOUT_META, 'text/html; charset=ISO-8859-1')).toContain(SJIS_TITLE);
		expect(detectEncoding(ascii('<title>plain</title>'), 'text/html; charset=ISO-8859-1')).toBe('utf-8');
		expect(detectEncoding(Buffer.alloc(0), 'text/html; charset=ISO-8859-1')).toBe('windows-1252');
		expect(decodeHtml(ascii('<html><head><title>Café crème</title></head><body>naïve façade</body></html>'), 'text/html; charset=ISO-8859-1')).toContain('Café crème');
	});

	test('UTF-8 と ISO-8859-1 以外の content-type の宣言は、そのまま使う', () => {
		expect(detectEncoding(SJIS_HTML, 'text/html; charset=euc-jp')).toBe('euc-jp');
	});
});

describe('decodeHtml', () => {
	test('meta charset のない Shift_JIS も chardet で読める', () => {
		expect(decodeHtml(SJIS_HTML_WITHOUT_META)).toContain(SJIS_TITLE);
	});

	test('BOM は結果に含めない', () => {
		expect(decodeHtml(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<p>あ</p>')]))).toBe('<p>あ</p>');
	});
});
