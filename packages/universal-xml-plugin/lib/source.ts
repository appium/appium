import {util} from '@appium/support';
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
import {normalizeAttributeValues, XML_ENTITY_DECODER} from './xml.js';

export const ATTR_PREFIX = '@_';
export const IDX_PATH_PREFIX = `${ATTR_PREFIX}indexPath`;

// the parser runs with preserveOrder, so every node is an object like {[nodeName]: childNodes,
// ':@': attrs} inside its parent's list of children, text content is {'#text': value} and a
// processing instruction is {'?target': ...}. comments are dropped and CDATA is merged into text
const ATTRS_KEY = ':@';
const TEXT_NODE_NAME = '#text';
const PI_NAME_PREFIX = '?';
// any character other than the four that XML counts as whitespace
const XML_NON_WHITESPACE_PATTERN = /[^ \t\n\r]/;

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
  // only nodes with attributes get an index path. the ios <AppiumAUT> root has none, so it
  // deliberately gets no path: the XCUITest driver leaves that wrapper out of the hierarchy it runs
  // queries against, so index paths have to be relative to the node below it. the android
  // <hierarchy> root has attributes and is part of the queried hierarchy, so it gets a path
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
 * @param opts.siblingIndex - Position of the node among its parent's element nodes, which becomes
 * the last step of its index path. Callers that set `addIndexPath` must supply it, as
 * `transformChildNodes` does; it defaults to 0
 * @param unknowns - Sets that unknown node and attribute names are added to, shared by the whole
 * traversal so they hold each name once however many nodes have it
 * @returns The `unknowns` sets
 */
export function transformNode(
  nodeObj: any,
  platform: string,
  {metadata, addIndexPath, parentPath, siblingIndex = 0}: TransformNodeOptions,
  unknowns: UnknownNames = {nodes: new Set(), attrs: new Set()},
): UnknownNames {
  const nodeName = getNodeName(nodeObj);
  // text content and processing instructions are not element nodes, so there is nothing to translate
  if (!nodeName) {
    return unknowns;
  }

  // the parser leaves the attributes entry out for nodes that have none
  const attrsObj = nodeObj[ATTRS_KEY] ?? {};
  const attrs = Object.keys(attrsObj);
  let thisIndexPath = parentPath || '';

  if (attrs.length && addIndexPath) {
    // use the position among the sibling nodes rather than the 'index' attribute. the driver runs
    // the translated query against this same source, where only the position counts, and on android
    // the attribute is the accessibility child index: the server leaves invisible children out of
    // the source without renumbering the others, so the attribute can skip numbers
    thisIndexPath = `${parentPath || ''}/${siblingIndex}`;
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
  let siblingIndex = 0;
  for (const childObj of childNodes) {
    transformNode(childObj, platform, {metadata, addIndexPath, parentPath: parentPath || '', siblingIndex}, unknowns);
    // xpath positions count element nodes only, not text content or processing instructions
    if (getNodeName(childObj)) {
      siblingIndex++;
    }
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
// turn a literal one into a line feed and then into a space. in text content a parser keeps tabs
// and line feeds, but turns a literal carriage return into a line feed (end-of-line handling), so
// text content escapes carriage returns too
const TEXT_ESCAPE_PATTERN = /[&<>"'\r]/g;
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
 * Gets the name of an element node object in the ordered form the parser produces
 *
 * @param nodeObj - The node object
 * @returns The node name, or undefined for text content and processing instructions
 */
function getNodeName(nodeObj: any): string | undefined {
  const nodeName = Object.keys(nodeObj).find((key) => key !== ATTRS_KEY);
  return nodeName === TEXT_NODE_NAME || nodeName?.startsWith(PI_NAME_PREFIX) ? undefined : nodeName;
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
    entityDecoder: XML_ENTITY_DECODER,
    // keep spaces at the start and end of attribute values. text that is only XML whitespace, such
    // as the indentation between elements, is still dropped, so the output indentation stays the
    // same. other text and CDATA content are kept as they are
    trimValues: false,
    tagValueProcessor: (_name, value) => (XML_NON_WHITESPACE_PATTERN.test(value) ? value : ''),
  });
});
