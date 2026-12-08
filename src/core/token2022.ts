/** Token-2022 mint layout: the base mint padded to an account's size, then an account-type byte and TLV extensions. */
const EXTENSIONS_OFFSET = 166;
/** `ExtensionType.TokenMetadata`. */
const TOKEN_METADATA = 19;
/** Update authority and mint precede the name in the metadata extension. */
const NAME_OFFSET = 64;

/**
 * The `name` field of a Token-2022 mint's embedded metadata extension, or null when the mint has
 * none (or the data is not a Token-2022 mint with extensions).
 */
export function readTokenMetadataName(data: Uint8Array): string | null {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  let offset = EXTENSIONS_OFFSET;
  while (offset + 4 <= buf.length) {
    const type = buf.readUInt16LE(offset);
    const length = buf.readUInt16LE(offset + 2);
    const start = offset + 4;
    if (type === TOKEN_METADATA) {
      const at = start + NAME_OFFSET;
      if (at + 4 > start + length || at + 4 > buf.length) return null;
      const nameLength = buf.readUInt32LE(at);
      if (at + 4 + nameLength > start + length) return null;
      return buf.toString('utf8', at + 4, at + 4 + nameLength);
    }
    if (type === 0) return null;
    offset = start + length;
  }
  return null;
}
