import { DomUtils } from 'htmlparser2';
import { parseDom, type HtmlDocument } from '@/html/dom.js';
import { defineBuiltinPlugin } from '@/plugin/define.js';

// Empty strings (absent elements, empty attributes) must fall through to the next source.
/* oxlint-disable typescript/prefer-nullish-coalescing */

/** The text of every element with this `id`, joined, as a CSS `#id` selector would give it. */
function textById(doc: HtmlDocument, id: string): string {
	return DomUtils.textContent(DomUtils.findAll(el => el.attribs['id'] === id, doc.children));
}

/** `content` of the first `<meta>` whose `attr` is exactly `value`, even when that one has no `content`. */
function metaContent(doc: HtmlDocument, attr: 'name' | 'property', value: string): string | undefined {
	return DomUtils.findOne(el => el.name === 'meta' && el.attribs[attr] === value, doc.children)?.attribs['content'];
}

const HOSTNAMES = new Set([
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
]);

/** Reads the product body (`#title`, `#landingImage`, `#productDescription`), so it needs the full DOM. */
export const amazon = defineBuiltinPlugin({
	name: 'summaly:amazon',

	test: url => HOSTNAMES.has(url.hostname),

	summarize: async ({ url, fetchPage }) => {
		// Redirects are always followed and content-length is never required, whatever the caller set.
		// The rest of the context (transport, User-Agent, lang, timeouts, size limit) still applies.
		const page = await fetchPage(url, { followRedirects: true, contentLengthRequired: false });
		const doc = parseDom(page.html);

		const title = textById(doc, 'title');

		const description =
			textById(doc, 'productDescription') ||
			metaContent(doc, 'name', 'description');

		const thumbnail = DomUtils.findOne(el => el.attribs['id'] === 'landingImage', doc.children)?.attribs['src'];

		const twitterCard =
			metaContent(doc, 'name', 'twitter:card') ||
			metaContent(doc, 'property', 'twitter:card');

		const thumbnailStyle =
			twitterCard === 'summary_large_image' ? 'summary_large_image' :
			twitterCard === 'summary' ? 'summary' :
			null;

		const playerUrl =
			metaContent(doc, 'property', 'twitter:player') ||
			metaContent(doc, 'name', 'twitter:player');

		const playerWidth =
			metaContent(doc, 'property', 'twitter:player:width') ||
			metaContent(doc, 'name', 'twitter:player:width');

		const playerHeight =
			metaContent(doc, 'property', 'twitter:player:height') ||
			metaContent(doc, 'name', 'twitter:player:height');

		return {
			title: title ? title.trim() : null,
			icon: 'https://www.amazon.com/favicon.ico',
			description: description ? description.trim() : null,
			thumbnail: thumbnail ? thumbnail.trim() : null,
			thumbnailStyle,
			player: {
				url: playerUrl || null,
				width: playerWidth ? parseInt(playerWidth) : null,
				height: playerHeight ? parseInt(playerHeight) : null,
				allow: playerUrl ? ['fullscreen', 'encrypted-media'] : [],
			},
			sitename: 'Amazon',
			activityPub: null,
			fediverseCreator: null,
		};
	},
});
