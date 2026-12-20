import type Summary from '@/summary.js';
import { general, type GeneralScrapingOptions } from '@/general.js';

const youtubeHosts = new Set([
	'youtube.com',
	'www.youtube.com',
	'm.youtube.com',
	'music.youtube.com',
	'youtube-nocookie.com',
	'www.youtube-nocookie.com',
	'youtu.be',
]);

/**
 * Parse a YouTube timestamp (`260`, `260s`, `4m20s`, `1h2m3s`) into seconds.
 * Returns null for anything else, including zero and negative values.
 */
function parseYouTubeTimestamp(value: string | null): number | null {
	if (!value) {
		return null;
	}
	if (/^\d+$/.test(value)) {
		const seconds = Number(value);
		return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
	}
	const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
	if (!match || (!match[1] && !match[2] && !match[3])) {
		return null;
	}
	const seconds =
		Number(match[1] ?? 0) * 3600 +
		Number(match[2] ?? 0) * 60 +
		Number(match[3] ?? 0);
	return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

/**
 * Carry the start time of a YouTube page URL (`?t=260`) over to its embed
 * player URL, which oEmbed / OpenGraph do not include. The embed player
 * takes the offset as the `start` parameter (in seconds).
 *
 * Returns the player URL unchanged when the page is not a YouTube page,
 * the player is not a YouTube embed, there is no valid timestamp, or the
 * player URL already specifies a start time.
 */
export function withYouTubeStartTime(playerUrl: string, pageUrl: string): string {
	let page: URL;
	let player: URL;
	try {
		page = new URL(pageUrl);
		player = new URL(playerUrl);
	} catch {
		return playerUrl;
	}
	if (!youtubeHosts.has(page.hostname) || !youtubeHosts.has(player.hostname)) {
		return playerUrl;
	}
	if (!player.pathname.startsWith('/embed/')) {
		return playerUrl;
	}
	if (player.searchParams.has('start') || player.searchParams.has('t')) {
		return playerUrl;
	}
	const seconds = parseYouTubeTimestamp(
		page.searchParams.get('t') ?? page.searchParams.get('start'),
	);
	if (seconds == null) {
		return playerUrl;
	}
	player.searchParams.set('start', String(seconds));
	return player.href;
}

export function test(url: URL): boolean {
	return youtubeHosts.has(url.hostname);
}

export async function summarize(url: URL, opts?: GeneralScrapingOptions): Promise<Summary | null> {
	const summary = await general(url, opts);
	if (summary?.player.url) {
		summary.player.url = withYouTubeStartTime(summary.player.url, url.href);
	}
	return summary;
}
