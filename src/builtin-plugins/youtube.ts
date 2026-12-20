import { defineBuiltinPlugin } from '@/plugin/define.js';

/** Hosts of the pages whose `t` is carried over. */
const PAGE_HOSTNAMES = new Set([
	'youtube.com',
	'www.youtube.com',
	'm.youtube.com',
	'music.youtube.com',
	'youtu.be',
]);

/** Hosts of the embedded players that take `start`. */
const PLAYER_HOSTNAMES = new Set([
	'youtube.com',
	'www.youtube.com',
	'youtube-nocookie.com',
	'www.youtube-nocookie.com',
]);

/** `260`, `260s`, `4m20s`, `1h2m3s` and the like. Every part is optional, but the whole must not be empty. */
const TIME_PATTERN = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/;

/** The start time `t` of a YouTube page URL in seconds, or null when it has none (or a malformed or zero one). */
export function parseStartTime(url: URL): number | null {
	const t = url.searchParams.get('t');
	const match = t ? TIME_PATTERN.exec(t) : null;

	if (!match) {
		return null;
	}
	const [, hours = '0', minutes = '0', seconds = '0'] = match;
	const total = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);

	return Number.isSafeInteger(total) && total > 0 ? total : null;
}

/**
 * Carries the start time of a YouTube URL (`?t=260`) over to the embedded player (`/embed/ID?start=260`), which the
 * oEmbed player does not have (#99). A transform, so it applies whoever summarized the page. Leaves the player alone
 * when it is not a YouTube embed, or when it already has a `start`.
 */
export const youtube = defineBuiltinPlugin({
	name: 'summaly:youtube',

	test: url => PAGE_HOSTNAMES.has(url.hostname) && parseStartTime(url) !== null,

	transform: async (summary, { url }) => {
		const start = parseStartTime(url);

		if (start === null || summary.player.url === null) {
			return summary;
		}

		let player: URL;

		try {
			player = new URL(summary.player.url);
		} catch {
			return summary;
		}

		if (!PLAYER_HOSTNAMES.has(player.hostname) || !player.pathname.startsWith('/embed/') || player.searchParams.has('start')) {
			return summary;
		}
		player.searchParams.set('start', String(start));

		return { ...summary, player: { ...summary.player, url: player.href } };
	},
});
