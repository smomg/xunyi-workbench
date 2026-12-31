import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

/** 身份 = 内容哈希（DR-1）。路径只是别名，永远不要拿路径当身份。 */
export function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 二进制（Excel 等）没有可靠文本形式，直接对字节求哈希 */
export function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}
