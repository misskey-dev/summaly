import { describe, expect, test } from 'vitest';
import { truncate } from '@/util/string.js';

describe('truncate', () => {
	test('上限以内ならそのまま返す', () => {
		expect(truncate('abc', 3)).toBe('abc');
		expect(truncate('a😀', 3)).toBe('a😀');
	});

	test('上限を超えたら先頭から上限まで返す', () => {
		expect(truncate('abcdef', 3)).toBe('abc');
		expect(truncate('a😀b', 3)).toBe('a😀');
	});

	test('サロゲートペアの途中では切らず、そのペアごと落とす', () => {
		expect(truncate('ab😀cd', 3)).toBe('ab');
		expect(truncate('😀😀', 1)).toBe('');
		expect(truncate('😀😀', 3)).toBe('😀');
	});

	test('上限 0 なら空文字列', () => {
		expect(truncate('😀', 0)).toBe('');
	});

	test('対になっていないサロゲートはそのまま扱う', () => {
		expect(truncate('a\uD83Dbc', 2)).toBe('a\uD83D');
		expect(truncate('a\uDE00bc', 2)).toBe('a\uDE00');
	});
});
