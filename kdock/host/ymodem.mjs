/**
 * YMODEM sender for the KDock `.fw` serial upgrade flow.
 *
 * Protocol (as implemented by KDock's Rust backend):
 *   1. receiver sends 'C' (0x43) to request the header;
 *   2. header = SOH block 0, payload `name\0<size>\0` padded to 128 bytes;
 *   3. receiver ACKs the header and sends 'C' again;
 *   4. data = STX 1024-byte blocks (SOH for the tail), seq/checksum, ACK each;
 *   5. EOT ends the transfer, receiver ACKs.
 *
 * The transport is injected (`io`) so the same state machine is unit-tested
 * against an in-memory receiver and used over a serial link in production.
 */

const SOH = 0x01
const STX = 0x02
const EOT = 0x04
const ACK = 0x06
const NAK = 0x15
const CAN = 0x18
const CRC_REQUEST = 0x43 // 'C'

/** CRC16/XMODEM (poly 0x1021, init 0). */
export function crc16(bytes) {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc & 0xffff
}

/** Build one YMODEM frame. */
export function frame(sequence, payload, size) {
  const header = size === 128 ? SOH : STX
  const data = Buffer.alloc(size, 0)
  payload.copy(data, 0, 0, Math.min(payload.length, size))
  const body = Buffer.alloc(3 + size + 2)
  body[0] = header
  body[1] = sequence & 0xff
  body[2] = ~sequence & 0xff
  data.copy(body, 3)
  const crc = crc16(data)
  body[3 + size] = (crc >> 8) & 0xff
  body[4 + size] = crc & 0xff
  return body
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Send one `.fw` image.
 * @param {{
 *   name: string,
 *   data: Buffer,
 *   io: {
 *     waitFor: (bytes: number[], timeout: number) => Promise<number>,
 *     write: (bytes: Buffer) => void,
 *     cancel?: () => void
 *   },
 *   onProgress?: (fraction: number) => void,
 *   log?: (text: string) => void,
 *   blockDelay?: number,
 * }} options
 */
export async function sendYmodem({ name, data, io, onProgress, log, blockDelay = 4 }) {
  const fileName = Buffer.from(String(name).replace(/[^\w.\-]/g, '_') || 'firmware.fw', 'utf8')
  const header = Buffer.alloc(128, 0)
  fileName.copy(header, 0, 0, Math.min(fileName.length, 100))
  const sizeText = Buffer.from(String(data.length), 'utf8')
  sizeText.copy(header, fileName.length + 1)

  log?.(`等待设备进入 YMODEM 接收状态 ...`)
  let byte = await io.waitFor([CRC_REQUEST], 30_000)
  if (byte !== CRC_REQUEST) throw new Error('设备没有发出 YMODEM 握手（C）')

  log?.(`发送文件头 ${name} (${data.length} B) ...`)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    io.write(frame(0, header, 128))
    const reply = await io.waitFor([ACK, NAK, CAN, ACK, CRC_REQUEST], 10_000).catch(() => null)
    if (reply === ACK) break
    if (reply === CAN) throw new Error('设备取消了传输')
    if (attempt === 3) throw new Error('文件头没有被确认')
  }

  byte = await io.waitFor([CRC_REQUEST], 10_000).catch(() => null)
  if (byte !== CRC_REQUEST) throw new Error('设备没有请求数据（C）')

  const totalBlocks = Math.max(1, Math.ceil(data.length / 1024))
  const needsEmptyTail = data.length > 0 && data.length % 1024 === 0
  const blockCount = totalBlocks + (needsEmptyTail ? 1 : 0)
  let offset = 0
  for (let index = 0; index < blockCount; index += 1) {
    const chunk = data.subarray(offset, offset + 1024)
    const useSmall = chunk.length < 1024 && chunk.length <= 128 && data.length <= 128
    const size = useSmall ? 128 : 1024
    const sequence = (index + 1) & 0xff
    let attempt = 0
    for (;;) {
      io.write(frame(sequence, chunk, size))
      const reply = await io.waitFor([ACK, NAK, CAN], 10_000).catch(() => NAK)
      if (reply === ACK) break
      if (reply === CAN) throw new Error('设备取消了传输')
      attempt += 1
      if (attempt >= 10) throw new Error(`第 ${index + 1}/${blockCount} 块重试 10 次仍未确认`)
      log?.(`重发第 ${index + 1} 块 ...`)
    }
    offset += chunk.length
    onProgress?.(Math.min(1, offset / Math.max(1, data.length)))
    if (blockDelay > 0) await sleep(blockDelay)
  }

  let acked = false
  for (let attempt = 0; attempt < 4 && !acked; attempt += 1) {
    io.write(Buffer.from([EOT]))
    const reply = await io.waitFor([ACK, NAK, CAN], 10_000).catch(() => null)
    if (reply === ACK) acked = true
    else if (reply === CAN) throw new Error('设备取消了传输')
  }
  if (!acked) throw new Error('EOT 没有被确认')
  log?.('YMODEM 传输完成')
  return { blocks: totalBlocks, bytes: data.length }
}

export const YMODEM = { SOH, STX, EOT, ACK, NAK, CAN, CRC_REQUEST, crc16, frame, sendYmodem }
