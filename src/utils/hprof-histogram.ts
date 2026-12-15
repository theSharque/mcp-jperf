import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";

const TAG_STRING = 0x01;
const TAG_LOAD_CLASS = 0x02;
const TAG_HEAP_DUMP = 0x0c;
const TAG_HEAP_DUMP_SEGMENT = 0x1c;

const HEAP_ROOT_UNKNOWN = 0xff;
const HEAP_ROOT_JNI_GLOBAL = 0x01;
const HEAP_ROOT_JNI_LOCAL = 0x02;
const HEAP_ROOT_JAVA_FRAME = 0x03;
const HEAP_ROOT_NATIVE_STACK = 0x04;
const HEAP_ROOT_STICKY_CLASS = 0x05;
const HEAP_ROOT_THREAD_BLOCK = 0x06;
const HEAP_ROOT_MONITOR_USED = 0x07;
const HEAP_ROOT_THREAD_OBJECT = 0x08;
const HEAP_CLASS_DUMP = 0x20;
const HEAP_INSTANCE_DUMP = 0x21;
const HEAP_OBJ_ARRAY_DUMP = 0x22;
const HEAP_PRIM_ARRAY_DUMP = 0x23;

const PRIM_NAME: Record<number, string> = {
  4: "boolean[]",
  5: "char[]",
  6: "float[]",
  7: "double[]",
  8: "byte[]",
  9: "short[]",
  10: "int[]",
  11: "long[]",
};

export interface HprofHistogramEntry {
  className: string;
  instances: number;
  bytes: number;
}

export interface HprofHistogramResult {
  format: string;
  idSize: number;
  timestampMs: number;
  fileSize: number;
  totalInstances: number;
  totalShallowBytes: number;
  totalClasses: number;
  entries: HprofHistogramEntry[];
  classPrefix?: string;
  filteredTotal?: number;
  filteredInstances?: number;
  filteredBytes?: number;
}

class HprofReader {
  private buf = Buffer.alloc(0);
  private pos = 0;
  private ended = false;
  private streamError: Error | undefined;
  private notify: (() => void) | undefined;
  consumed = 0;

  constructor(stream: Readable) {
    stream.on("data", (chunk: Buffer) => {
      this.buf = this.pos === 0 ? Buffer.concat([this.buf, chunk]) : Buffer.concat([this.buf.subarray(this.pos), chunk]);
      this.pos = 0;
      this.notify?.();
    });
    stream.on("end", () => {
      this.ended = true;
      this.notify?.();
    });
    stream.on("error", (err: Error) => {
      this.streamError = err;
      this.ended = true;
      this.notify?.();
    });
  }

  private available(): number {
    return this.buf.length - this.pos;
  }

  private compact(): void {
    if (this.pos === 0) return;
    this.buf = this.buf.subarray(this.pos);
    this.pos = 0;
  }

  async need(n: number): Promise<void> {
    while (this.available() < n) {
      if (this.streamError) throw this.streamError;
      if (this.ended) throw new Error("Unexpected EOF in HPROF");
      await new Promise<void>((resolve) => {
        this.notify = resolve;
      });
      this.notify = undefined;
    }
  }

  async u1(): Promise<number> {
    await this.need(1);
    const v = this.buf[this.pos];
    this.pos += 1;
    this.consumed += 1;
    return v;
  }

  async u2(): Promise<number> {
    await this.need(2);
    const v = this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    this.consumed += 2;
    return v;
  }

  async u4(): Promise<number> {
    await this.need(4);
    const v = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    this.consumed += 4;
    return v;
  }

  async u8(): Promise<bigint> {
    await this.need(8);
    const v = this.buf.readBigUInt64BE(this.pos);
    this.pos += 8;
    this.consumed += 8;
    return v;
  }

  async id(idSize: number): Promise<bigint> {
    if (idSize === 8) return this.u8();
    return BigInt(await this.u4());
  }

  async skip(n: number): Promise<void> {
    let left = n;
    while (left > 0) {
      await this.need(1);
      const take = Math.min(left, this.available());
      this.pos += take;
      this.consumed += take;
      left -= take;
      if (this.pos > 4 * 1024 * 1024) this.compact();
    }
  }

  async bytes(n: number): Promise<Buffer> {
    await this.need(n);
    const out = Buffer.from(this.buf.subarray(this.pos, this.pos + n));
    this.pos += n;
    this.consumed += n;
    return out;
  }

  eof(): boolean {
    return this.ended && this.available() === 0;
  }

  async atEnd(): Promise<boolean> {
    if (this.available() > 0) return false;
    if (this.ended) return true;
    await new Promise<void>((resolve) => {
      this.notify = resolve;
    });
    this.notify = undefined;
    return this.ended && this.available() === 0;
  }
}

function typeSize(type: number, idSize: number): number {
  switch (type) {
    case 2:
      return idSize;
    case 4:
    case 8:
      return 1;
    case 5:
    case 9:
      return 2;
    case 6:
    case 10:
      return 4;
    case 7:
    case 11:
      return 8;
    default:
      throw new Error(`Unknown HPROF type ${type}`);
  }
}

function jniToJava(raw: string): string {
  let dims = 0;
  let name = raw;
  while (name.startsWith("[")) {
    dims += 1;
    name = name.slice(1);
  }
  const prim: Record<string, string> = {
    Z: "boolean",
    C: "char",
    F: "float",
    D: "double",
    B: "byte",
    S: "short",
    I: "int",
    J: "long",
  };
  let base: string;
  if (name.startsWith("L") && name.endsWith(";")) {
    base = name.slice(1, -1).replace(/\//g, ".");
  } else if (name.length === 1 && prim[name]) {
    base = prim[name];
  } else {
    base = name.replace(/\//g, ".");
  }
  return base + "[]".repeat(dims);
}

function matchesPrefix(className: string, prefix: string): boolean {
  const p = prefix.replace(/\//g, ".");
  if (className === p) return true;
  if (className.startsWith(p + ".") || className.startsWith(p + "[")) return true;
  return className.includes("." + p);
}

async function skipValue(reader: HprofReader, type: number, idSize: number): Promise<void> {
  await reader.skip(typeSize(type, idSize));
}

async function parseClassDump(
  reader: HprofReader,
  idSize: number,
  instanceSizeByClass: Map<bigint, number>
): Promise<void> {
  const classId = await reader.id(idSize);
  await reader.skip(4);
  await reader.id(idSize);
  await reader.id(idSize);
  await reader.id(idSize);
  await reader.id(idSize);
  await reader.id(idSize);
  await reader.id(idSize);
  const instanceSize = await reader.u4();
  instanceSizeByClass.set(classId, instanceSize);

  const cp = await reader.u2();
  for (let i = 0; i < cp; i++) {
    await reader.skip(2);
    const t = await reader.u1();
    await skipValue(reader, t, idSize);
  }
  const statics = await reader.u2();
  for (let i = 0; i < statics; i++) {
    await reader.id(idSize);
    const t = await reader.u1();
    await skipValue(reader, t, idSize);
  }
  const fields = await reader.u2();
  for (let i = 0; i < fields; i++) {
    await reader.id(idSize);
    await reader.u1();
  }
}

async function parseHeapDump(
  reader: HprofReader,
  length: number,
  idSize: number,
  strings: Map<bigint, string>,
  classNameId: Map<bigint, bigint>,
  instanceSizeByClass: Map<bigint, number>,
  counts: Map<string, { instances: number; bytes: number }>
): Promise<void> {
  const end = reader.consumed + length;
  const arrayHeader = idSize === 8 ? 24 : 16;
  const objectHeader = idSize === 8 ? 16 : 8;

  const add = (className: string, instances: number, bytes: number): void => {
    const cur = counts.get(className);
    if (cur) {
      cur.instances += instances;
      cur.bytes += bytes;
    } else {
      counts.set(className, { instances, bytes });
    }
  };

  const nameOf = (classId: bigint): string => {
    const sid = classNameId.get(classId);
    if (sid === undefined) return `unknown@class=${classId}`;
    const raw = strings.get(sid);
    if (!raw) return `unknown@string=${sid}`;
    return jniToJava(raw);
  };

  while (reader.consumed < end) {
    const sub = await reader.u1();
    switch (sub) {
      case HEAP_ROOT_UNKNOWN:
      case HEAP_ROOT_STICKY_CLASS:
      case HEAP_ROOT_MONITOR_USED:
        await reader.id(idSize);
        break;
      case HEAP_ROOT_JNI_GLOBAL:
        await reader.id(idSize);
        await reader.id(idSize);
        break;
      case HEAP_ROOT_JNI_LOCAL:
      case HEAP_ROOT_JAVA_FRAME:
      case HEAP_ROOT_THREAD_OBJECT:
        await reader.id(idSize);
        await reader.skip(8);
        break;
      case HEAP_ROOT_NATIVE_STACK:
      case HEAP_ROOT_THREAD_BLOCK:
        await reader.id(idSize);
        await reader.skip(4);
        break;
      case HEAP_CLASS_DUMP:
        await parseClassDump(reader, idSize, instanceSizeByClass);
        break;
      case HEAP_INSTANCE_DUMP: {
        await reader.id(idSize);
        await reader.skip(4);
        const classId = await reader.id(idSize);
        const dataSize = await reader.u4();
        await reader.skip(dataSize);
        const instSize = instanceSizeByClass.get(classId);
        const bytes = instSize && instSize > 0 ? instSize : dataSize + objectHeader;
        add(nameOf(classId), 1, bytes);
        break;
      }
      case HEAP_OBJ_ARRAY_DUMP: {
        await reader.id(idSize);
        await reader.skip(4);
        const n = await reader.u4();
        const arrayClassId = await reader.id(idSize);
        await reader.skip(n * idSize);
        add(nameOf(arrayClassId), 1, arrayHeader + n * idSize);
        break;
      }
      case HEAP_PRIM_ARRAY_DUMP: {
        await reader.id(idSize);
        await reader.skip(4);
        const n = await reader.u4();
        const elemType = await reader.u1();
        const elemBytes = typeSize(elemType, idSize);
        await reader.skip(n * elemBytes);
        add(PRIM_NAME[elemType] ?? `prim[${elemType}][]`, 1, arrayHeader + n * elemBytes);
        break;
      }
      default:
        throw new Error(`Unknown HPROF heap subrecord 0x${sub.toString(16)}`);
    }
  }
}

export async function parseHprofHistogram(
  filepath: string,
  options?: {
    topN?: number;
    classPrefix?: string;
    onProgress?: (bytesRead: number, fileSize: number) => void;
  }
): Promise<HprofHistogramResult> {
  const fileSize = statSync(filepath).size;
  const stream = createReadStream(filepath, { highWaterMark: 8 * 1024 * 1024 });
  const reader = new HprofReader(stream);
  const topN = options?.topN ?? 20;
  const classPrefix = options?.classPrefix?.trim();

  const magicBuf: number[] = [];
  while (true) {
    const b = await reader.u1();
    if (b === 0) break;
    magicBuf.push(b);
    if (magicBuf.length > 32) throw new Error("Invalid HPROF header");
  }
  const format = Buffer.from(magicBuf).toString("ascii");
  if (!format.startsWith("JAVA PROFILE 1.0.")) {
    throw new Error(`Unsupported HPROF magic: ${format}`);
  }

  const idSize = await reader.u4();
  if (idSize !== 4 && idSize !== 8) throw new Error(`Unsupported HPROF idSize ${idSize}`);
  const timestampMs = Number(await reader.u8());

  const strings = new Map<bigint, string>();
  const classNameId = new Map<bigint, bigint>();
  const instanceSizeByClass = new Map<bigint, number>();
  const counts = new Map<string, { instances: number; bytes: number }>();
  let lastProgress = 0;

  const maybeProgress = (): void => {
    if (!options?.onProgress) return;
    if (reader.consumed - lastProgress < 8 * 1024 * 1024 && reader.consumed < fileSize) return;
    lastProgress = reader.consumed;
    options.onProgress(reader.consumed, fileSize);
  };

  while (!(await reader.atEnd())) {
    const tag = await reader.u1();
    await reader.skip(4);
    const length = await reader.u4();
    if (tag === TAG_STRING) {
      const sid = await reader.id(idSize);
      const text = await reader.bytes(length - idSize);
      strings.set(sid, text.toString("utf8"));
    } else if (tag === TAG_LOAD_CLASS) {
      await reader.skip(4);
      const classId = await reader.id(idSize);
      await reader.skip(4);
      const nameId = await reader.id(idSize);
      classNameId.set(classId, nameId);
    } else if (tag === TAG_HEAP_DUMP || tag === TAG_HEAP_DUMP_SEGMENT) {
      await parseHeapDump(reader, length, idSize, strings, classNameId, instanceSizeByClass, counts);
    } else {
      await reader.skip(length);
    }
    maybeProgress();
  }

  let entries: HprofHistogramEntry[] = [...counts.entries()].map(([className, v]) => ({
    className,
    instances: v.instances,
    bytes: v.bytes,
  }));
  entries.sort((a, b) => b.bytes - a.bytes);

  const totalInstances = entries.reduce((s, e) => s + e.instances, 0);
  const totalShallowBytes = entries.reduce((s, e) => s + e.bytes, 0);
  const totalClasses = entries.length;

  const result: HprofHistogramResult = {
    format,
    idSize,
    timestampMs,
    fileSize,
    totalInstances,
    totalShallowBytes,
    totalClasses,
    entries: [],
  };

  if (classPrefix) {
    const filtered = entries.filter((e) => matchesPrefix(e.className, classPrefix));
    result.classPrefix = classPrefix;
    result.filteredTotal = filtered.length;
    result.filteredInstances = filtered.reduce((s, e) => s + e.instances, 0);
    result.filteredBytes = filtered.reduce((s, e) => s + e.bytes, 0);
    entries = filtered;
  }

  result.entries = entries.slice(0, topN);
  return result;
}
