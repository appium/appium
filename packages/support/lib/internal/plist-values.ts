const MAX_UID = 0xffffffff;

/** Returns a Buffer view of binary-like input, or null for anything else */
export function toBufferIfBinaryLike(data: unknown): Buffer | null {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data instanceof Uint8Array) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  return null;
}

/** Upgrades the parsed `<data>` payloads from plain Uint8Array instances to Buffers */
export function toBufferDeep(value: unknown): unknown {
  return mapDeep(value, (node) => (node instanceof Uint8Array ? toBufferIfBinaryLike(node) : node));
}

/** Renames `{UID: n}` to the `{CF$UID: n}` shape, which plist writes as a keyed archive UID */
export function toCfUidDeep(value: unknown): unknown {
  return mapDeep(value, (node) => {
    const uid = getSoleNumber(node, 'UID');
    if (uid === undefined) {
      return node;
    }
    if (!Number.isInteger(uid) || uid < 0 || uid > MAX_UID) {
      throw new RangeError(`UID ${uid} does not fit in 32 bits`);
    }
    return {CF$UID: uid};
  });
}

/** Renames parsed `{CF$UID: n}` UIDs back to the `{UID: n}` shape */
export function fromCfUidDeep(value: unknown): unknown {
  return mapDeep(value, (node) => {
    const uid = getSoleNumber(node, 'CF$UID');
    return uid === undefined ? node : {UID: uid};
  });
}

/** Applies `convert` to every node; unchanged branches keep their identity */
function mapDeep(value: unknown, convert: (node: unknown) => unknown): unknown {
  const converted = convert(value);
  if (converted !== value) {
    return converted;
  }
  if (value === null || typeof value !== 'object' || value instanceof Date || ArrayBuffer.isView(value)) {
    return value;
  }
  let changed = false;
  const visit = (child: unknown): unknown => {
    const result = mapDeep(child, convert);
    changed ||= result !== child;
    return result;
  };
  const copy = Array.isArray(value)
    ? value.map(visit)
    : Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child)]));
  return changed ? copy : value;
}

/** Returns the number if `key` is the only property of `node` */
function getSoleNumber(node: unknown, key: string): number | undefined {
  if (node === null || typeof node !== 'object') {
    return;
  }
  const value = (node as Record<string, unknown>)[key];
  return typeof value === 'number' && Object.keys(node).length === 1 ? value : undefined;
}
