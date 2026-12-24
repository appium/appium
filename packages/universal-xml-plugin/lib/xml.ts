import {DOMParser, MIME_TYPE, XMLSerializer} from '@xmldom/xmldom';
import type {EntityDecoderOptions} from 'fast-xml-parser';

// a literal tab, line feed or carriage return inside an attribute value. the match has to start at
// an attribute name after whitespace, so the closing quote of a value that ends in '=' is not taken
// for an opening one. '<' cannot appear in a value, so the scan stops at the next tag. a value or
// text that looks like ' name="' can still give a false match, which only costs the normalization
// pass, but a real one is never missed
const LITERAL_ATTR_WHITESPACE_PATTERN = /\s[^\s"'<>/=]+\s*=\s*(?:"[^"<]*|'[^'<]*)[\t\n\r]/;

// the five entities XML predefines and numeric character references
const XML_REFERENCE_PATTERN = /&(?:#(\d+)|#x([\da-fA-F]+)|(amp|lt|gt|quot|apos));/g;
const XML_PREDEFINED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * Entity decoder for fast-xml-parser that resolves only what XML itself defines: the five
 * predefined entities and numeric character references. HTML named entities such as `&copy;` or
 * `&nbsp;` are left as they are, as an XML parser would do. Entities declared in a DOCTYPE are not
 * expanded either; the drivers do not send one.
 */
export const XML_ENTITY_DECODER: EntityDecoderOptions = {
  decode: decodeXmlReferences,
  addInputEntities: () => {},
  setExternalEntities: () => {},
  reset: () => {},
  setXmlVersion: () => {},
};

/**
 * Line-ending normalization as XML 1.0 defines it, for xmldom: CR LF and a lone CR become LF.
 *
 * xmldom follows XML 1.1 by default, which also turns U+0085, U+2028 and U+2029 into line feeds.
 * The drivers read the source as XML 1.0 and keep those characters, so the plugin has to as well.
 *
 * @param input - The XML source
 * @returns The source with normalized line endings
 */
export function normalizeXmlLineEndings(input: string): string {
  return input.replace(/\r\n?/g, '\n');
}

/**
 * Applies XML attribute-value normalization to a source before it goes to the XML parser.
 *
 * fast-xml-parser does not do this itself: it keeps a literal tab, line feed or carriage return
 * in an attribute value as is, and its entity decoder also turns `&#9;`, `&#10;` and `&#13;` into
 * the same characters, so the two can no longer be told apart. An XML parser must turn the
 * literal ones into spaces and keep the referenced ones, which is how the drivers and the XPath
 * query side (xmldom) read the source. xmldom does the normalization here and writes the remaining
 * tabs, line feeds and carriage returns back as character references for the parser to decode.
 *
 * Sources without a literal tab, line feed or carriage return in an attribute value have nothing
 * to normalize and skip the DOM pass.
 *
 * @param xmlStr - The source XML
 * @returns The normalized XML, or the source unchanged if xmldom cannot parse it
 */
export function normalizeAttributeValues(xmlStr: string): string {
  if (!LITERAL_ATTR_WHITESPACE_PATTERN.test(xmlStr)) {
    return xmlStr;
  }
  try {
    const doc = new DOMParser({
      normalizeLineEndings: normalizeXmlLineEndings,
      onError: () => {},
    }).parseFromString(xmlStr, MIME_TYPE.XML_TEXT);
    // after the parse every carriage return left in the document came from a reference. the
    // serializer writes them back in attribute values, but not in text, where the next parse
    // would turn a literal one into a line feed
    return new XMLSerializer().serializeToString(doc).replace(/\r/g, '&#13;');
  } catch {
    return xmlStr;
  }
}

/**
 * Replaces the five predefined XML entities and numeric character references with the characters
 * they stand for. A numeric reference to a code point that is not an XML character is left as is.
 *
 * @param value - The text or attribute value
 * @returns The decoded value
 */
export function decodeXmlReferences(value: string): string {
  if (!value.includes('&')) {
    return value;
  }
  return value.replace(XML_REFERENCE_PATTERN, (ref, dec?: string, hex?: string, name?: string) => {
    if (name) {
      return XML_PREDEFINED_ENTITIES[name];
    }
    const codePoint = dec ? Number(dec) : parseInt(hex as string, 16);
    return isXmlChar(codePoint) ? String.fromCodePoint(codePoint) : ref;
  });
}

/**
 * Checks whether a code point is allowed in an XML 1.0 document
 *
 * @param codePoint - The code point
 * @returns Whether it matches the XML 1.0 `Char` production
 */
function isXmlChar(codePoint: number): boolean {
  return (
    codePoint === 0x9 ||
    codePoint === 0xa ||
    codePoint === 0xd ||
    (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
    (codePoint >= 0x10000 && codePoint <= 0x10ffff)
  );
}
