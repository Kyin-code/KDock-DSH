/**
 * KDock firmware package (`.fw`) support.
 *
 * The format is a 64-byte little-endian header followed by the raw image:
 *
 *   0  u32 magic 0x5746594B ("KYFW")      16 u32 header CRC32 (computed with
 *   4  u16 header version (1)                 bytes 16..20 zeroed)
 *   6  u16 header size (64)                20 u32 version 0xA5 << 24 | major << 16 | minor << 8 | patch
 *   8  u32 payload size                    24 u32 target address
 *  12  u32 payload CRC32                   28 u32 timestamp (unix seconds)
 *                                          32 char[16] board
 *                                          48 char[16] note
 *                                          64 payload
 */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

const MAGIC = 0x5746594b
const HEADER_VERSION = 1
const HEADER_SIZE = 64

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

/** @param {Buffer} bytes */
export function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function cstring(bytes) {
  const end = bytes.indexOf(0)
  return (end >= 0 ? bytes.subarray(0, end) : bytes).toString('utf8').trim()
}

function versionString(value) {
  if ((value >>> 24) === 0xa5) {
    const major = (value >>> 16) & 0xff
    const minor = (value >>> 8) & 0xff
    const patch = value & 0xff
    return `${major}.${minor}.${patch}`
  }
  return `${value >>> 24}.${(value >>> 16) & 0xff}.${(value >>> 8) & 0xff}.${value & 0xff}`
}

/**
 * Validate and describe one firmware image.
 * @param {Buffer} data
 * @param {string} name
 */
export function parseFirmware(data, name = 'firmware.fw') {
  if (!Buffer.isBuffer(data) || data.length < HEADER_SIZE) {
    throw new Error('文件太小，不是 .fw 升级包')
  }
  if (data.readUInt32LE(0) !== MAGIC) {
    throw new Error('不是 .fw 升级包（裸 .bin 没有版本号，请先打成 .fw）')
  }
  const headerVersion = data.readUInt16LE(4)
  const headerSize = data.readUInt16LE(6)
  if (headerVersion !== HEADER_VERSION || headerSize !== HEADER_SIZE) {
    throw new Error(`包头版本/长度不支持：${headerVersion}/${headerSize}`)
  }
  const payloadSize = data.readUInt32LE(8)
  const payloadCrc = data.readUInt32LE(12)
  const headerCrc = data.readUInt32LE(16)
  const version = data.readUInt32LE(20)
  const header = Buffer.from(data.subarray(0, HEADER_SIZE))
  header.writeUInt32LE(0, 16)
  const actualHeaderCrc = crc32(header)
  if (actualHeaderCrc !== headerCrc) {
    throw new Error(
      `包头 CRC 不对（文件 ${headerCrc.toString(16).toUpperCase()} / 实算 ${actualHeaderCrc
        .toString(16)
        .toUpperCase()}）`,
    )
  }
  if (HEADER_SIZE + payloadSize !== data.length) {
    throw new Error(`长度不符：包头声明 ${payloadSize} 字节 payload，文件实际 ${data.length - HEADER_SIZE} 字节`)
  }
  const payload = data.subarray(HEADER_SIZE)
  const actualPayloadCrc = crc32(payload)
  if (actualPayloadCrc !== payloadCrc) {
    throw new Error(
      `镜像 CRC 不对（包头 ${payloadCrc.toString(16).toUpperCase()} / 实算 ${actualPayloadCrc
        .toString(16)
        .toUpperCase()}）`,
    )
  }
  return {
    version: versionString(version),
    payload_size: payloadSize,
    payload_crc32: payloadCrc,
    file_size: data.length,
    file_crc32: crc32(data),
    board: cstring(data.subarray(32, 48)),
    name: cstring(data.subarray(48, 64)) || basename(name),
    target_addr: data.readUInt32LE(24),
    timestamp: data.readUInt32LE(28),
    header_version: headerVersion,
  }
}

/** Read one `.fw` from disk and describe it. */
export async function describeFirmware(path) {
  const data = await readFile(String(path))
  return { ...parseFirmware(data, String(path)), path: String(path) }
}

/**
 * Build a `.fw` package (format-parity packer; the device-side packer produces
 * the same bytes). Used by the panel's packing helpers and tests.
 * @param {Buffer} payload
 * @param {{version?: string, board?: string, note?: string, target?: number}} [options]
 */
export function makeFirmware(payload, options = {}) {
  const header = Buffer.alloc(HEADER_SIZE)
  header.writeUInt32LE(MAGIC, 0)
  header.writeUInt16LE(HEADER_VERSION, 4)
  header.writeUInt16LE(HEADER_SIZE, 6)
  header.writeUInt32LE(payload.length, 8)
  header.writeUInt32LE(crc32(payload), 12)
  header.writeUInt32LE(0, 16)
  header.writeUInt32LE(versionToU32(options.version ?? '1.0.0'), 20)
  header.writeUInt32LE(Number(options.target) || 0x08020400, 24)
  header.writeUInt32LE(Math.floor(Date.now() / 1000), 28)
  header.write(String(options.board ?? '').slice(0, 15), 32, 'utf8')
  header.write(String(options.note ?? '').slice(0, 15), 48, 'utf8')
  header.writeUInt32LE(crc32(header), 16)
  return Buffer.concat([header, payload])
}

/** `major.minor.patch` → the device's 0xA5-prefixed u32. */
export function versionToU32(text) {
  const parts = String(text)
    .trim()
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)
  const [major = 0, minor = 0, patch = 0] = parts
  return ((0xa5 << 24) | ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff)) >>> 0
}
