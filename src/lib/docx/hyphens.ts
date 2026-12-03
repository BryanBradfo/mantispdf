/**
 * Real hyphens at line ends. The Markdown pass joins "exam-" + "ple" into "example" whenever the next
 * line starts in lowercase; that also eats the hyphen of compounds cut after it ("well-" + "known").
 * The Word export keeps the hyphen when:
 * - the part before it has at least 3 letters,
 * - the glyph is a hard hyphen (U+002D or U+2010; soft hyphens always join), and
 * - the same compound appears hyphenated inside a line somewhere else in the document.
 * Otherwise the word is joined, as in Markdown.
 */

const HYPHENS = /[-‐]/u;

/** Every compound written with a hyphen inside a line ("well-known", "state-of", "of-the"), lowercased. */
export function hyphenatedCompounds(texts: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const text of texts)
    for (const token of text.split(/\s+/)) {
      if (!HYPHENS.test(token)) continue;
      const segments = token.split(/[-‐]/u);
      for (let i = 1; i < segments.length; i++) {
        const left = /\p{L}+$/u.exec(segments[i - 1])?.[0];
        const right = /^\p{L}+/u.exec(segments[i])?.[0];
        if (left && right) out.add(`${left}-${right}`.toLowerCase());
      }
    }
  return out;
}

/** The `keepHyphen` test for `joinLine`: `text` ends with "<letters>-", `next` is the following line. */
export function keepHyphenRule(compounds: Set<string>): (text: string, next: string) => boolean {
  return (text, next) => {
    const left = /(\p{L}+)[-‐]$/u.exec(text)?.[1];
    const right = /^\p{L}+/u.exec(next)?.[0];
    return !!left && !!right && left.length >= 3 && compounds.has(`${left}-${right}`.toLowerCase());
  };
}
