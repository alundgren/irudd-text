export interface IconPicture {
  readonly size: number;
  readonly png: Uint8Array;
  readonly rgba: Uint8Array;
}

const ICO_HEADER_BYTES = 6;
const ICO_ENTRY_BYTES = 16;
const ICO_TYPE_ICON = 1;
const ICO_BITS_PER_PIXEL = 32;
const ICO_LARGEST_SIZE = 256;

const BITMAP_HEADER_BYTES = 40;
const BYTES_PER_PIXEL = 4;
const MASK_ROW_BITS = 32;

const ICNS_HEADER_BYTES = 8;
const ICNS_TYPES_BY_SIZE: ReadonlyMap<number, readonly string[]> = new Map([
  [32, ["ic11"]],
  [64, ["ic12"]],
  [128, ["ic07"]],
  [256, ["ic08", "ic13"]],
  [512, ["ic09", "ic14"]],
  [1_024, ["ic10"]],
]);

export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256] as const;
export const ICNS_SIZES = [...ICNS_TYPES_BY_SIZE.keys()];

function bitmapFrom({ size, rgba }: IconPicture): Buffer {
  const header = Buffer.alloc(BITMAP_HEADER_BYTES);
  header.writeUInt32LE(BITMAP_HEADER_BYTES, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(ICO_BITS_PER_PIXEL, 14);
  const bottomRowFirst = Buffer.alloc(size * size * BYTES_PER_PIXEL);
  const rowBytes = size * BYTES_PER_PIXEL;
  for (let row = 0; row < size; row++) {
    bottomRowFirst.set(
      rgba.subarray(row * rowBytes, (row + 1) * rowBytes),
      (size - 1 - row) * rowBytes,
    );
  }
  for (let at = 0; at < bottomRowFirst.length; at += BYTES_PER_PIXEL) {
    const red = bottomRowFirst[at]!;
    bottomRowFirst[at] = bottomRowFirst[at + 2]!;
    bottomRowFirst[at + 2] = red;
  }
  const unusedMask = Buffer.alloc(Math.ceil(size / MASK_ROW_BITS) * BYTES_PER_PIXEL * size);
  return Buffer.concat([header, bottomRowFirst, unusedMask]);
}

function contentForIco(picture: IconPicture): Uint8Array {
  return picture.size === ICO_LARGEST_SIZE ? picture.png : bitmapFrom(picture);
}

export function icoFrom(pictures: readonly IconPicture[]): Buffer {
  const header = Buffer.alloc(ICO_HEADER_BYTES + ICO_ENTRY_BYTES * pictures.length);
  header.writeUInt16LE(ICO_TYPE_ICON, 2);
  header.writeUInt16LE(pictures.length, 4);
  const contents = pictures.map(contentForIco);
  let pictureStart = header.length;
  for (const [index, { size }] of pictures.entries()) {
    if (size > ICO_LARGEST_SIZE) {
      throw new RangeError(`An .ico picture can be at most ${ICO_LARGEST_SIZE} pixels: ${size}`);
    }
    const contentBytes = contents[index]!.length;
    const entry = ICO_HEADER_BYTES + ICO_ENTRY_BYTES * index;
    const sizeByte = size % ICO_LARGEST_SIZE;
    header.writeUInt8(sizeByte, entry);
    header.writeUInt8(sizeByte, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(ICO_BITS_PER_PIXEL, entry + 6);
    header.writeUInt32LE(contentBytes, entry + 8);
    header.writeUInt32LE(pictureStart, entry + 12);
    pictureStart += contentBytes;
  }
  return Buffer.concat([header, ...contents]);
}

function icnsPart(type: string, content: Uint8Array): Buffer {
  const header = Buffer.alloc(ICNS_HEADER_BYTES);
  header.write(type, "ascii");
  header.writeUInt32BE(ICNS_HEADER_BYTES + content.length, 4);
  return Buffer.concat([header, content]);
}

export function icnsFrom(pictures: readonly IconPicture[]): Buffer {
  const parts = pictures.flatMap(({ size, png }) => {
    const types = ICNS_TYPES_BY_SIZE.get(size);
    if (!types) {
      throw new RangeError(`An .icns file has no place for ${size} pixels`);
    }
    return types.map((type) => icnsPart(type, png));
  });
  return icnsPart("icns", Buffer.concat(parts));
}
