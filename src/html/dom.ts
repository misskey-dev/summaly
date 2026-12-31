import { DomHandler, DomUtils, Parser } from 'htmlparser2';
import { MAX_DEPTH } from './head.js';

export type HtmlDocument = DomHandler['root'];

/**
 * A full DOM of `html`, for the plugins that read more than the head (Amazon's page body, the post in X's oEmbed
 * HTML). Everything else uses parseHead.
 * Entities in text and attribute values are decoded, and CRLF and lone CR become LF as the HTML standard's input
 * preprocessing does (htmlparser2 keeps them as they are).
 * The content of `<noscript>` is left out: a browser with scripting enabled does not render it, so a fallback such
 * as `<noscript><img id="landingImage"></noscript>` is not taken for the real element.
 * Like parseHead, it stops when the nesting goes deeper than MAX_DEPTH and returns the tree read so far.
 */
export function parseDom(html: string): HtmlDocument {
	// The handler needs the parser to pause it, and the parser needs the handler, so it is assigned after both exist.
	const ref: { parser: Parser | null } = { parser: null };

	const handler = new (class extends DomHandler {
		override onopentag(name: string, attribs: Record<string, string>): void {
			super.onopentag(name, attribs);
			// tagStack holds the root and every open element. The element just opened is kept, so the tree stays
			// balanced; pause() stops the tokenizer right after this tag.
			if (this.tagStack.length - 1 > MAX_DEPTH) {
				ref.parser?.pause();
			}
		}
	})();

	const parser = new Parser(handler);

	ref.parser = parser;
	// While paused, end() does not resume: the rest stays untokenized.
	parser.write(html.replace(/\r\n?/g, '\n'));
	parser.end();

	for (const noscript of DomUtils.findAll(el => el.name === 'noscript', handler.root.children)) {
		noscript.children = [];
	}

	return handler.root;
}
