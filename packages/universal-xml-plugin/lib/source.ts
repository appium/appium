import {util} from '@appium/support';
import {DOMParser, MIME_TYPE, XMLSerializer} from '@xmldom/xmldom';
import {XMLBuilder, XMLParser} from 'fast-xml-parser';

import {ATTR_MAP, REMOVE_ATTRS} from './attr-map.js';
import NODE_MAP from './node-map.js';
import {TRANSFORMS} from './transformers.js';
import type {
  NodesAndAttributes,
  TransformMetadata,
  TransformNodeOptions,
  TransformSourceXmlOptions,
  UniversalNameMap,
  UnknownNames,
} from './types.js';

export const ATTR_PREFIX = '@_';
export const IDX_PATH_PREFIX = `${ATTR_PREFIX}indexPath`;
export const IDX_PREFIX = `${ATTR_PREFIX}index`;

// the parser runs with preserveOrder, so every node is an object like {[nodeName]: childNodes,
// ':@': attrs} inside its parent's list of children, and text content is {'#text': value}
const ATTRS_KEY = ':@';
const TEXT_NODE_NAME = '#text';

/**
 * Transforms source XML to universal format
 *
 * @param xmlStr - The XML string to transform
 * @param platform - The platform name ('ios' or 'android')
 * @param opts - Transformation options
 * @param opts.metadata - Optional metadata object
 * @param opts.addIndexPath - Whether to add index path attributes
 * @returns Promise resolving to transformed XML and unknown nodes/attributes
 */
export async function transformSourceXml(
  xmlStr: string,
  platform: string,
  {metadata = {} as TransformMetadata, addIndexPath = false}: TransformSourceXmlOptions = {},
): Promise<{xml: string; unknowns: NodesAndAttributes}> {
  // the ios <AppiumAUT> root deliberately gets no index path: the XCUITest driver leaves that
  // wrapper out of the hierarchy it runs queries against, so index paths have to be relative to
  // the node below it. the android <hierarchy> root does carry an index attribute and is part of
  // the queried hierarchy, so it keeps its index path
  const xmlObj = singletonXmlParser().parse(normalizeAttributeValues(xmlStr));
  const {nodes, attrs} = transformChildNodes(xmlObj, platform, {
    metadata,
    addIndexPath,
    parentPath: '',
  });
  let transformedXml = singletonXmlBuilder().build(xmlObj).trim();
  transformedXml = `<?xml version="1.0" encoding="UTF-8"?>\n${transformedXml}`;
  return {xml: transformedXml, unknowns: {nodes: [...nodes], attrs: [...attrs]}};
}

/**
 * Gets the universal node name for a platform-specific node name
 *
 * @param nodeName - The platform-specific node name
 * @param platform - The platform name
 * @returns The universal node name or null if not found
 */
export function getUniversalNodeName(nodeName: string, platform: string): string | null {
  return getUniversalName(NODE_MAP, nodeName, platform);
}

/**
 * Gets the universal attribute name for a platform-specific attribute name
 *
 * @param attrName - The platform-specific attribute name
 * @param platform - The platform name
 * @returns The universal attribute name or null if not found
 */
export function getUniversalAttrName(attrName: string, platform: string): string | null {
  return getUniversalName(ATTR_MAP, attrName, platform);
}

/**
 * Transforms a node object and its subtree in place
 *
 * @param nodeObj - The node object to transform, in the ordered form the parser produces
 * @param platform - The platform name
 * @param opts - Transformation options
 * @param unknowns - Sets that unknown node and attribute names are added to, shared by the whole
 * traversal so they hold each name once however many nodes have it
 * @returns The `unknowns` sets
 */
export function transformNode(
  nodeObj: any,
  platform: string,
  {metadata, addIndexPath, parentPath}: TransformNodeOptions,
  unknowns: UnknownNames = {nodes: new Set(), attrs: new Set()},
): UnknownNames {
  const nodeName = Object.keys(nodeObj).find((key) => key !== ATTRS_KEY);
  // text content has no name or attributes to translate
  if (!nodeName || nodeName === TEXT_NODE_NAME) {
    return unknowns;
  }

  // the parser leaves the attributes entry out for nodes that have none
  const attrsObj = nodeObj[ATTRS_KEY] ?? {};
  const attrs = Object.keys(attrsObj);
  let thisIndexPath = parentPath || '';

  if (attrs.length && addIndexPath) {
    if (!attrs.includes(IDX_PREFIX)) {
      throw new Error(`Index path is required but node found with no 'index' attribute`);
    }

    thisIndexPath = `${parentPath || ''}/${attrsObj[IDX_PREFIX] as string}`;
    attrsObj[IDX_PATH_PREFIX] = thisIndexPath;
  }

  const transformFn = TRANSFORMS[platform as keyof typeof TRANSFORMS];
  if (transformFn) {
    transformFn(attrsObj, metadata || ({} as TransformMetadata));
  }
  for (const attr of transformAttrs(attrsObj, attrs, platform)) {
    unknowns.attrs.add(attr);
  }

  // before modifying the name of this node, recurse down and modify the subtree
  transformChildNodes(nodeObj[nodeName], platform, {metadata, addIndexPath, parentPath: thisIndexPath}, unknowns);

  // now translate the node name. the node object keeps its place in the parent's list of children,
  // so siblings stay in document order even when several of them get the same universal name
  const universalName = getUniversalNodeName(nodeName, platform);
  if (universalName === null) {
    unknowns.nodes.add(nodeName);
  } else {
    nodeObj[universalName] = nodeObj[nodeName];
    delete nodeObj[nodeName];
  }
  return unknowns;
}

/**
 * Transforms a list of child nodes in place, keeping their order
 *
 * @param childNodes - The child nodes, in the ordered form the parser produces
 * @param platform - The platform name
 * @param opts - Transformation options
 * @param unknowns - Sets that unknown node and attribute names are added to, see `transformNode`
 * @returns The `unknowns` sets
 */
export function transformChildNodes(
  childNodes: any[],
  platform: string,
  {metadata, addIndexPath, parentPath}: TransformNodeOptions,
  unknowns: UnknownNames = {nodes: new Set(), attrs: new Set()},
): UnknownNames {
  for (const childObj of childNodes) {
    transformNode(childObj, platform, {metadata, addIndexPath, parentPath: parentPath || ''}, unknowns);
  }
  return unknowns;
}

/**
 * Transforms attributes of a node object
 *
 * @param nodeObj - The node object containing attributes
 * @param attrs - Array of attribute keys
 * @param platform - The platform name
 * @returns Array of unknown attribute names
 */
export function transformAttrs(nodeObj: any, attrs: string[], platform: string): string[] {
  const unknownAttrs: string[] = [];
  for (const attr of attrs) {
    const cleanAttr = attr.substring(2);
    if ((REMOVE_ATTRS as readonly string[]).includes(cleanAttr)) {
      delete nodeObj[attr];
      continue;
    }
    const universalAttr = getUniversalAttrName(cleanAttr, platform);
    if (universalAttr === null) {
      unknownAttrs.push(cleanAttr);
      continue;
    }
    const newAttr = `${ATTR_PREFIX}${universalAttr}`;
    if (newAttr !== attr) {
      nodeObj[newAttr] = nodeObj[attr];
      delete nodeObj[attr];
    }
  }
  return unknownAttrs;
}

/**
 * Gets the universal name for a platform-specific name from a name map
 *
 * @param nameMap - The name mapping object
 * @param name - The platform-specific name
 * @param platform - The platform name
 * @returns The universal name or null if not found
 */
function getUniversalName(
  nameMap: UniversalNameMap | Readonly<UniversalNameMap>,
  name: string,
  platform: string,
): string | null {
  for (const translatedName of Object.keys(nameMap)) {
    const sourceNodes = nameMap[translatedName]?.[platform];
    if (Array.isArray(sourceNodes) && sourceNodes.includes(name)) {
      return translatedName;
    }
    if (sourceNodes === name) {
      return translatedName;
    }
  }
  return null;
}

// the characters the builder has to write as references. tab, line feed and carriage return are
// allowed in attribute values, but an XML parser turns each of them into a space (attribute-value
// normalization), so in attributes they have to be written as character references. U+0085, U+2028
// and U+2029 are escaped too: XML 1.1 line-ending handling, which xmldom applies by default, would
// turn a literal one into a line feed and then into a space
const TEXT_ESCAPE_PATTERN = /[&<>"']/g;
const ATTR_ESCAPE_PATTERN = /[&<>"'\t\n\r\u0085\u2028\u2029]/g;
const XML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
  '\t': '&#9;',
  '\n': '&#10;',
  '\r': '&#13;',
  '\u0085': '&#133;',
  '\u2028': '&#8232;',
  '\u2029': '&#8233;',
};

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
 * Escapes the characters matched by `pattern` in a string value for the XML builder
 *
 * @param value - The value to escape. Values that are not strings are returned unchanged
 * @param pattern - The characters to escape, either `TEXT_ESCAPE_PATTERN` or `ATTR_ESCAPE_PATTERN`
 * @returns The escaped value
 */
function escapeXml(value: unknown, pattern: RegExp): unknown {
  return typeof value === 'string' ? value.replace(pattern, (char) => XML_ESCAPES[char]) : value;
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
function normalizeAttributeValues(xmlStr: string): string {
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

const singletonXmlBuilder = util.memoize(function makeXmlBuilder() {
  return new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: ATTR_PREFIX,
    suppressBooleanAttributes: false,
    format: true,
    preserveOrder: true,
    // the built-in escaping only knows the five predefined entities, so escape here instead
    processEntities: false,
    attributeValueProcessor: (_name, value) => escapeXml(value, ATTR_ESCAPE_PATTERN),
    tagValueProcessor: (_name, value) => escapeXml(value, TEXT_ESCAPE_PATTERN),
  });
});

const singletonXmlParser = util.memoize(function makeXmlParser() {
  return new XMLParser({
    ignoreAttributes: false,
    ignoreDeclaration: true,
    attributeNamePrefix: ATTR_PREFIX,
    preserveOrder: true,
    // decode numeric character references such as &#10; for a line break in an attribute value.
    // otherwise they stay literal text and the builder escapes their '&' again
    htmlEntities: true,
    // keep spaces at the start and end of attribute values. text nodes are still trimmed, which
    // drops the whitespace-only ones between elements, so the output indentation stays the same
    trimValues: false,
    tagValueProcessor: (_name, value) => value.trim(),
  });
});
