function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * The first `max` UTF-16 code units of `s`, or `s` itself when it is no longer. A surrogate pair the cut would split
 * is left out whole, so the result never ends in half a character.
 */
export function truncate(s: string, max: number): string {
	if (s.length <= max) {
		return s;
	}

	const end = max > 0 && isHighSurrogate(s.charCodeAt(max - 1)) && isLowSurrogate(s.charCodeAt(max)) ? max - 1 : max;

	return s.slice(0, end);
}
