import { crc32, deflateSync } from 'node:zlib';

/**
 * Minimal but well-formed samples of every allowed type (and one disallowed), built in code so no
 * binary fixtures are committed. Used by the type detection unit tests and the e2e tests.
 */

const u32be = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u16le = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};

function pngChunk(type: string, data: Buffer): Buffer {
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  return Buffer.concat([u32be(data.length), typed, u32be(crc32(typed))]);
}

/** A 1×1 grey PNG. */
function png(): Buffer {
  const ihdr = Buffer.concat([u32be(1), u32be(1), Buffer.from([8, 0, 0, 0, 0])]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.from([0, 0x80]))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** An uncompressed ("stored") ZIP archive, enough for Office formats. */
function zip(entries: Record<string, string>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(text, 'utf8');
    const crc = crc32(data);
    const common = Buffer.concat([
      u16le(20), // version needed
      u16le(0), // flags
      u16le(0), // method: stored
      u16le(0), // time
      u16le(0x21), // date
      u32le(crc),
      u32le(data.length),
      u32le(data.length),
      u16le(nameBytes.length),
      u16le(0), // extra length
    ]);
    const header = Buffer.concat([u32le(0x04034b50), common, nameBytes]);
    local.push(header, data);
    central.push(
      Buffer.concat([
        u32le(0x02014b50),
        u16le(20), // version made by
        common,
        u16le(0), // comment length
        u16le(0), // disk
        u16le(0), // internal attributes
        u32le(0), // external attributes
        u32le(offset),
        nameBytes,
      ]),
    );
    offset += header.length + data.length;
  }
  const centralDir = Buffer.concat(central);
  const count = Object.keys(entries).length;
  const end = Buffer.concat([
    u32le(0x06054b50),
    u16le(0),
    u16le(0),
    u16le(count),
    u16le(count),
    u32le(centralDir.length),
    u32le(offset),
    u16le(0),
  ]);
  return Buffer.concat([...local, centralDir, end]);
}

function office(part: string, mainType: string): Buffer {
  const types =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${mainType}.main+xml"/>` +
    '</Types>';
  return zip({ '[Content_Types].xml': types, [part]: '<?xml version="1.0"?><root/>' });
}

/** An ISO BMFF file: an `ftyp` box with the given major brand, then an empty `mdat`. */
function isoBmff(brand: string): Buffer {
  const ftyp = Buffer.concat([
    Buffer.from(brand, 'latin1'),
    u32be(0x200),
    Buffer.from(`${brand}isommp41`, 'latin1'),
  ]);
  return Buffer.concat([
    u32be(8 + ftyp.length),
    Buffer.from('ftyp', 'latin1'),
    ftyp,
    u32be(8),
    Buffer.from('mdat', 'latin1'),
  ]);
}

/** An EBML header with DocType `webm`. */
function webm(): Buffer {
  const body = Buffer.concat([
    Buffer.from([0x42, 0x86, 0x81, 0x01]), // EBMLVersion 1
    Buffer.from([0x42, 0x82, 0x84]), // DocType, 4 bytes
    Buffer.from('webm', 'latin1'),
    Buffer.from([0x42, 0x87, 0x81, 0x04]), // DocTypeVersion 4
    Buffer.from([0x42, 0x85, 0x81, 0x02]), // DocTypeReadVersion 2
  ]);
  return Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | body.length]),
    body,
    Buffer.alloc(64),
  ]);
}

/** An empty ID3v2 tag followed by MPEG-1 Layer III frames. */
function mp3(): Buffer {
  const id3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const frame = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(413)]);
  return Buffer.concat([id3, frame, frame, frame]);
}

/** A mono 8 kHz PCM WAV with a few silent samples. */
function wav(): Buffer {
  const data = Buffer.alloc(16);
  const fmt = Buffer.concat([u16le(1), u16le(1), u32le(8000), u32le(16000), u16le(2), u16le(16)]);
  const body = Buffer.concat([
    Buffer.from('WAVEfmt ', 'latin1'),
    u32le(fmt.length),
    fmt,
    Buffer.from('data', 'latin1'),
    u32le(data.length),
    data,
  ]);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), u32le(body.length), body]);
}

/** A lossless 1×1 WebP. */
function webp(): Buffer {
  const vp8l = Buffer.from([0x2f, 0x00, 0x00, 0x00, 0x00, 0x88, 0x88, 0x08, 0x08]);
  const body = Buffer.concat([
    Buffer.from('WEBPVP8L', 'latin1'),
    u32le(vp8l.length),
    vp8l,
    Buffer.alloc(vp8l.length % 2),
  ]);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), u32le(body.length), body]);
}

function jpeg(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\0', 'latin1'),
    Buffer.from([0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** A PDF header with a random body. Detection only reads the header; previews will fail on it. */
export function pdf(size = 1024): Buffer {
  const bytes = Buffer.alloc(size, 0x20);
  bytes.write('%PDF-1.7\n', 0, 'latin1');
  bytes.write('\n%%EOF\n', size - 7, 'latin1');
  return bytes;
}

/** Samples keyed by the extension they are valid for, plus `exe` (never allowed). */
export const SAMPLES = {
  pdf: pdf(),
  png: png(),
  jpg: jpeg(),
  jpeg: jpeg(),
  webp: webp(),
  txt: Buffer.from('Meeting notes\nПривет\n', 'utf8'),
  md: Buffer.from('# Agenda\n\n- Пункт один\n', 'utf8'),
  docx: office('word/document.xml', 'wordprocessingml.document'),
  pptx: office('ppt/presentation.xml', 'presentationml.presentation'),
  xlsx: office('xl/workbook.xml', 'spreadsheetml.sheet'),
  mp4: isoBmff('isom'),
  m4a: isoBmff('M4A '),
  webm: webm(),
  mp3: mp3(),
  wav: wav(),
  /** A DOS/PE executable header. */
  exe: Buffer.concat([Buffer.from('MZ', 'latin1'), Buffer.alloc(126)]),
} satisfies Record<string, Buffer>;
