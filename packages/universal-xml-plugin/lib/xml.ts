import {DOMParser, MIME_TYPE, XMLSerializer} from '@xmldom/xmldom';

// a literal tab, line feed or carriage return inside an attribute value. '<' cannot appear in a
// value, so the scan stops at the next tag. text content can give a false match, which only costs
// the normalization pass, but a real one is never missed
const LITERAL_ATTR_WHITESPACE_PATTERN = /=\s*(?:"[^"<]*|'[^'<]*)[\t\n\r]/;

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
 * in an attribute value as is, and with `htmlEntities` it also turns `&#9;`, `&#10;` and `&#13;`
 * into the same characters, so the two can no longer be told apart. An XML parser must turn the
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
    return new XMLSerializer().serializeToString(doc);
  } catch {
    return xmlStr;
  }
}
