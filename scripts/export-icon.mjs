import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import pngToIco from 'png-to-ico'

const source = fileURLToPath(new URL('../resources/qingyue-icon.png', import.meta.url))
const target = fileURLToPath(new URL('../resources/qingyue.ico', import.meta.url))

await writeFile(target, await pngToIco(source))
