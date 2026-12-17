// OTRK-11 test helper: build a gzip/ustar tarball in the shape `npm pack`
// emits, so the release scripts' strict reader and receipt checks can be
// exercised without a registry, a network or a real install.
import { gzipSync } from "node:zlib";

const BLOCK = 512;

function octal(value: number, width: number): Buffer {
  const digits = value.toString(8);
  if (digits.length > width - 1)
    throw new Error(`octal value ${value} does not fit in ${width}`);
  return Buffer.from(digits.padStart(width - 1, "0") + "\0", "latin1");
}

function header(name: string, size: number): Buffer {
  const block = Buffer.alloc(BLOCK, 0);
  block.write(name, 0, 100, "latin1");
  octal(0o644, 8).copy(block, 100);
  octal(0, 8).copy(block, 108);
  octal(0, 8).copy(block, 116);
  octal(size, 12).copy(block, 124);
  octal(0, 12).copy(block, 136);
  block.fill(0x20, 148, 156);
  block[156] = 0x30; // regular file
  block.write("ustar\0", 257, 6, "latin1");
  block.write("00", 263, 2, "latin1");
  let sum = 0;
  for (let index = 0; index < BLOCK; index += 1) sum += block.readUInt8(index);
  octal(sum, 7).copy(block, 148);
  block[155] = 0x20;
  return block;
}

/** Build a gzip tarball from `package/<path>` entries (paths without `package/`). */
export function packTarball(files: Record<string, string | Buffer>): Buffer {
  const parts: Buffer[] = [];
  for (const [path, content] of Object.entries(files)) {
    const data =
      typeof content === "string" ? Buffer.from(content, "utf8") : content;
    parts.push(header(`package/${path}`, data.length));
    parts.push(data);
    const padding = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (padding > 0) parts.push(Buffer.alloc(padding, 0));
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return gzipSync(Buffer.concat(parts));
}

/** The minimal package.json bytes a candidate receipt binds to. */
export function manifestBytes(
  name: string,
  version: string,
  extra: Record<string, unknown> = {},
): Buffer {
  return Buffer.from(
    `${JSON.stringify({ name, version, ...extra }, null, 2)}\n`,
    "utf8",
  );
}
