import {DOMParser, MIME_TYPE, XMLSerializer} from '@xmldom/xmldom';
import type {EntityDecoderOptions} from 'fast-xml-parser';

// a literal tab/LF/CR in an attribute value. anchored on an attribute name, so a value ending in
// '=' is not read as an opening quote. a rare false match only costs the normalization pass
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
 * fast-xml-parser entity decoder for the five predefined XML entities and numeric references only.
 * HTML entities such as `&nbsp;` and DOCTYPE entities are left as they are.
 */
export const XML_ENTITY_DECODER: EntityDecoderOptions = {
  decode: decodeXmlReferences,
  addInputEntities: () => {},
  setExternalEntities: () => {},
  reset: () => {},
  setXmlVersion: () => {},
};

/**
 * XML 1.0 line-ending normalization for xmldom: CR LF and a lone CR become LF. xmldom's XML 1.1
 * default also converts U+0085, U+2028 and U+2029, which the drivers keep.
 *
 * @param input - The XML source
 * @returns The source with normalized line endings
 */
export function normalizeXmlLineEndings(input: string): string {
  return input.replace(/\r\n?/g, '\n');
}

/**
 * Turns a literal tab/LF/CR in attribute values into a space via xmldom, as an XML parser does, so
 * fast-xml-parser can tell it from `&#9;`/`&#10;`/`&#13;`. Skipped if no such literal exists.
 * Only fatal xmldom errors are caught: error-level ones (e.g. an invalid tag name) are not.
 *
 * @param xmlStr - The source XML
 * @returns The normalized XML, or the source unchanged on a fatal parse error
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
    // every CR left came from a reference; the serializer escapes it in attributes but not in text
    return new XMLSerializer().serializeToString(doc).replace(/\r/g, '&#13;');
  } catch {
    return xmlStr;
  }
}

/**
 * Decodes the predefined XML entities and numeric references; non-XML code points are left as is
 *
 * @param value - The text or attribute value
 * @returns The decoded value
 */
function decodeXmlReferences(value: string): string {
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
