/** The two halves of a plain tar file, for exports and backups that any system can open. */

const BLOCK = 512;

function header(name: string, size: number, type = "0"): Buffer {
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, 100, "utf8");
  block.write("0000644\0", 100);
  block.write("0000000\0", 108);
  block.write("0000000\0", 116);
  // Eleven octal digits reach 8 GB, more than any single file here may have.
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  block.write("00000000000\0", 136);
  block.write("        ", 148);
  block.write(type, 156);
  block.write("ustar\0" + "00", 257);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}
const padding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

export function* tarFile(name: string, body: Uint8Array | string): Generator<Uint8Array> {
  const bytes = typeof body === "string" ? Buffer.from(body) : body;
  if (Buffer.byteLength(name) > 100) {
    // The name goes in front as a file of its own, as GNU tar and all others read it.
    const long = Buffer.from(`${name}\0`);
    yield header("././@LongLink", long.length, "L");
    yield long;
    yield padding(long.length);
  }
  yield header(name.slice(0, 100), bytes.length);
  yield bytes;
  yield padding(bytes.length);
}
export const tarEnd = () => Buffer.alloc(BLOCK * 2);

/** Reads one entry after the other. The body of an entry is given whole. */
export async function* readTar(source: AsyncIterable<Uint8Array>): AsyncGenerator<{ name: string; body: Buffer }> {
  const from = source[Symbol.asyncIterator]();
  let chunks: Buffer[] = [];
  let have = 0;
  const take = async (count: number): Promise<Buffer | null> => {
    while (have < count) {
      const next = await from.next();
      if (next.done) return null;
      chunks.push(Buffer.from(next.value));
      have += next.value.length;
    }
    const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    chunks = [all.subarray(count)];
    have -= count;
    return all.subarray(0, count);
  };
  let longName: string | null = null;
  for (;;) {
    const block = await take(BLOCK);
    if (!block) throw new Error("The file ends too early. It may not have been saved completely.");
    if (block.every((byte) => byte === 0)) return;
    const text = (start: number, length: number) => block.toString("utf8", start, start + length).replace(/\0[\s\S]*$/, "");
    const size = parseInt(text(124, 12), 8);
    if (!Number.isFinite(size)) throw new Error("This is not a tar file.");
    const body = await take(size);
    if (!body || !(await take(padding(size).length)))
      throw new Error("The file ends too early. It may not have been saved completely.");
    const type = text(156, 1);
    if (type === "L") longName = body.toString("utf8").replace(/\0+$/, "");
    else {
      const name = longName ?? text(0, 100);
      longName = null;
      if (type === "0" || type === "") yield { name, body };
    }
  }
}
