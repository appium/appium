export interface NodesAndAttributes {
  nodes: string[];
  attrs: string[];
}

/**
 * Unknown node and attribute names collected while a source tree is transformed
 */
export interface UnknownNames {
  nodes: Set<string>;
  attrs: Set<string>;
}

/**
 * Metadata used for XML transformations
 */
export interface TransformMetadata {
  appPackage?: string;
  [key: string]: any;
}

export interface TransformSourceXmlOptions {
  metadata?: TransformMetadata;
  addIndexPath?: boolean;
}

export interface TransformNodeOptions extends TransformSourceXmlOptions {
  parentPath?: string;
  /** position of the node among its parent's child nodes, counting element nodes only */
  siblingIndex?: number;
}

/**
 * Type for platform-specific name mappings
 * Values can be a string or an array of strings (for many-to-one mappings)
 */
export type PlatformNameMap = Record<string, string | readonly string[]>;

/**
 * Type for universal name maps
 * Keys are universal names, values are platform-specific mappings
 */
export type UniversalNameMap = Record<string, Partial<PlatformNameMap>>;
