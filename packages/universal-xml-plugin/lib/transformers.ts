import {ATTR_PREFIX} from './source.js';
import type {TransformMetadata} from './types.js';

/**
 * Defines all platforms with available transformers.
 */
export const TRANSFORMS = {ios, android};

/**
 * No-op transformer for iOS source XML.
 * @param attrs Attributes of the node to transform, keyed with the `@_` prefix (no child nodes).
 */
function ios(attrs: any): void {
  void attrs;
  // iOS transformer does nothing
}

/**
 * Normalizes Android-specific attributes in source XML.
 * @param attrs Attributes of the node to transform, keyed with the `@_` prefix (no child nodes).
 * @param metadata Transformation metadata.
 */
function android(attrs: any, metadata: TransformMetadata): void {
  // strip android:id from front of id
  const resId = attrs[`${ATTR_PREFIX}resource-id`];
  if (resId && metadata.appPackage) {
    attrs[`${ATTR_PREFIX}resource-id`] = resId.replace(`${metadata.appPackage}:id/`, '');
  }

  // turn bounds attr into rect-based attrs
  if (attrs[`${ATTR_PREFIX}bounds`]) {
    const boundsArray = attrs[`${ATTR_PREFIX}bounds`].split(/\[|\]|,/).filter((str: string) => str !== '');
    const [x, y, x2, y2] = boundsArray;
    const width = parseInt(x2, 10) - parseInt(x, 10);
    const height = parseInt(y2, 10) - parseInt(y, 10);
    attrs[`${ATTR_PREFIX}x`] = x;
    attrs[`${ATTR_PREFIX}y`] = y;
    attrs[`${ATTR_PREFIX}width`] = width.toString();
    attrs[`${ATTR_PREFIX}height`] = height.toString();
  }
}
