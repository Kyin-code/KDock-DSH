/**
 * Build a minimal ARM ELF32 executable used to exercise the runtime analyzer
 * without hardware/toolchains: two functions, one BL edge, symbols + sections.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE = 0x08000000
const TEXT_OFF = 0x100
const SYMTAB_OFF = 0x200
const STRTAB_OFF = 0x300
const SHSTRTAB_OFF = 0x320
const SHOFF = 0x400
const ENTRY = BASE + TEXT_OFF

const code = Buffer.alloc(0x20)
code.writeUInt32LE(0xeb000002, 0x00) // bl helper (main+8 -> helper)
code.writeUInt32LE(0xe12fff1e, 0x04) // bx lr
code.writeUInt32LE(0xe12fff1e, 0x10) // helper: bx lr

const strtab = Buffer.from('\0main\0helper\0', 'utf8')
const shstrtab = Buffer.from('\0.text\0.symtab\0.strtab\0.shstrtab\0', 'utf8')

const symtab = Buffer.alloc(16 * 3)
// symbol 0: null
symtab.writeUInt32LE(1, 16) // main name offset
symtab.writeUInt32LE(ENTRY, 20) // st_value
symtab.writeUInt32LE(8, 24) // st_size
symtab.writeUInt8(0x12, 28) // GLOBAL FUNC
symtab.writeUInt16LE(1, 30) // shndx .text
symtab.writeUInt32LE(6, 32) // helper name offset
symtab.writeUInt32LE(ENTRY + 0x10, 36)
symtab.writeUInt32LE(4, 40)
symtab.writeUInt8(0x12, 44)
symtab.writeUInt16LE(1, 46)

const total = SHOFF + 5 * 40
const out = Buffer.alloc(total)
// ELF header
out.write('\x7fELF', 0, 'latin1')
out[4] = 1 // ELFCLASS32
out[5] = 1 // little endian
out[6] = 1 // version
out.writeUInt16LE(2, 16) // ET_EXEC
out.writeUInt16LE(40, 18) // EM_ARM
out.writeUInt32LE(1, 20)
out.writeUInt32LE(ENTRY, 24)
out.writeUInt32LE(52, 28) // phoff
out.writeUInt32LE(SHOFF, 32)
out.writeUInt32LE(0x05000000, 36) // EABI5
out.writeUInt16LE(52, 40)
out.writeUInt16LE(32, 42)
out.writeUInt16LE(1, 44)
out.writeUInt16LE(40, 46)
out.writeUInt16LE(5, 48)
out.writeUInt16LE(4, 50)
// program header
out.writeUInt32LE(1, 52) // PT_LOAD
out.writeUInt32LE(0, 56)
out.writeUInt32LE(BASE, 60)
out.writeUInt32LE(BASE, 64)
out.writeUInt32LE(total, 68)
out.writeUInt32LE(total, 72)
out.writeUInt32LE(5, 76) // R|X
out.writeUInt32LE(0x1000, 80)
// payload
code.copy(out, TEXT_OFF)
symtab.copy(out, SYMTAB_OFF)
strtab.copy(out, STRTAB_OFF)
shstrtab.copy(out, SHSTRTAB_OFF)

function section(index, nameOff, type, flags, addr, offset, size, link, info, align, entsize) {
  const at = SHOFF + index * 40
  out.writeUInt32LE(nameOff, at)
  out.writeUInt32LE(type, at + 4)
  out.writeUInt32LE(flags, at + 8)
  out.writeUInt32LE(addr, at + 12)
  out.writeUInt32LE(offset, at + 16)
  out.writeUInt32LE(size, at + 20)
  out.writeUInt32LE(link, at + 24)
  out.writeUInt32LE(info, at + 28)
  out.writeUInt32LE(align, at + 32)
  out.writeUInt32LE(entsize, at + 36)
}

section(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
section(1, 1, 1, 0x6, BASE + TEXT_OFF, TEXT_OFF, 0x20, 0, 0, 4, 0) // .text
section(2, 7, 2, 0, 0, SYMTAB_OFF, symtab.length, 3, 1, 4, 16) // .symtab -> .strtab
section(3, 15, 3, 0, 0, STRTAB_OFF, strtab.length, 0, 0, 1, 0) // .strtab
section(4, 23, 3, 0, 0, SHSTRTAB_OFF, shstrtab.length, 0, 0, 1, 0) // .shstrtab

const target =
  process.argv[2] ||
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '.devdata', 'runtime-test', 'sample-arm.elf')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, out)
console.log(`wrote ${target} (${out.length} bytes, entry 0x${ENTRY.toString(16)})`)
