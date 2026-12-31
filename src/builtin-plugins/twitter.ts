import { DomUtils, ElementType } from 'htmlparser2';
import { clip } from '@/extract/text.js';
import { parseDom, type HtmlDocument } from '@/html/dom.js';
import { defineBuiltinPlugin } from '@/plugin/define.js';

const HOSTNAMES = new Set([
	'x.com',
	'www.x.com',
	'mobile.x.com',
	'twitter.com',
	'www.twitter.com',
	'mobile.twitter.com',
]);

/**
 * `/{screen_name}/status/{id}`, `/i/status/{id}` and `/i/web/status/{id}`, also with `statuses` and with anything
 * after the ID (`/photo/1` and the like).
 */
const STATUS_PATH = /^\/(?:i\/web|\w+)\/status(?:es)?\/(\d+)(?:\/|$)/;

const OEMBED_ENDPOINT = 'https://publish.x.com/oembed';

/** The ID of the post a URL on X points to, or null when it is not a post. */
export function parseStatusId(url: URL): string | null {
	if (!['http:', 'https:'].includes(url.protocol) || !HOSTNAMES.has(url.hostname)) {
		return null;
	}

	return STATUS_PATH.exec(url.pathname)?.[1] ?? null;
}

type OEmbedResponse = {
	author_name?: unknown;
	author_url?: unknown;
	html?: unknown;
	provider_name?: unknown;
};

/** The text of `nodes` as it reads, with `<br>` as a line break. */
function textWithBreaks(nodes: HtmlDocument['children']): string {
	let text = '';

	for (const node of nodes) {
		if (node.type === ElementType.Text) {
			text += node.data;
		} else if (node.type === ElementType.Tag) {
			text += node.name === 'br' ? '\n' : textWithBreaks(node.children);
		}
	}

	return text;
}

/** The text of the post in the blockquote the oEmbed API gives, or null when it has none. */
function postText(html: string): string | null {
	const doc = parseDom(html);
	const blockquote = DomUtils.findOne(el => el.name === 'blockquote', doc.children);
	// The first <p> is the post; after it come the author and the date.
	const paragraph = blockquote ? DomUtils.findOne(el => el.name === 'p', blockquote.children) : null;
	const text = paragraph ? textWithBreaks(paragraph.children).trim() : '';

	return text === '' ? null : text;
}

/** The screen name in an `author_url` such as `https://x.com/XDevelopers`, or null. */
function screenName(authorUrl: unknown): string | null {
	if (typeof authorUrl !== 'string') {
		return null;
	}

	try {
		const name = new URL(authorUrl).pathname.slice(1);

		return /^\w+$/.test(name) ? name : null;
	} catch {
		return null;
	}
}

/**
 * Posts on X (#103). The page no longer has the post in its HTML, so it is read from the oEmbed API instead.
 * The API gives the text and the author but not the images, so there is no thumbnail.
 */
export const twitter = defineBuiltinPlugin({
	name: 'summaly:twitter',

	test: url => parseStatusId(url) !== null,

	summarize: async ({ url, fetch }) => {
		const id = parseStatusId(url);

		if (id === null) {
			return null;
		}

		const endpoint = new URL(OEMBED_ENDPOINT);

		// The API reads only the ID; the screen name can be anything.
		endpoint.searchParams.set('url', `https://x.com/i/status/${id}`);
		endpoint.searchParams.set('omit_script', 'true');
		endpoint.searchParams.set('dnt', 'true');

		const body = (await fetch(endpoint)).json() as OEmbedResponse | null;

		if (typeof body !== 'object' || body === null || typeof body.html !== 'string') {
			throw new Error('fetch failed');
		}

		const authorName = typeof body.author_name === 'string' && body.author_name.trim() !== '' ? body.author_name.trim() : null;
		const screen = screenName(body.author_url);
		const title =
			authorName && screen ? `${authorName} (@${screen})` :
			authorName ?? (screen ? `@${screen}` : null);
		const text = postText(body.html);

		return {
			title,
			icon: 'https://abs.twimg.com/favicons/twitter.3.ico',
			description: text ? clip(text, 300) : null,
			thumbnail: null,
			thumbnailStyle: null,
			player: {
				url: null,
				width: null,
				height: null,
				allow: [],
			},
			sitename: typeof body.provider_name === 'string' && body.provider_name !== '' ? body.provider_name : 'X',
			activityPub: null,
			fediverseCreator: null,
		};
	},
});
