import { readFile, mkdir, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const storePackage = process.argv.includes('--store');
const output = path.resolve(root, 'dist', 'mindnote-extension');
if (!output.startsWith(path.resolve(root) + path.sep)) throw new Error('Invalid package output path.');
const files = [
  'manifest.json', 'background.js', 'styles.css', 'config.js',
  'popup.html', 'popup.css', 'popup.js',
  'library.html', 'library.css', 'library.js',
  'options.html', 'options.css', 'options.js',
  'lib/model.js', 'lib/sync.js', 'lib/account-client.js', 'lib/telegram.js', 'lib/rich-content.js', 'lib/page-tools.js', 'README.md',
  'content/main.js', 'content/loader.js', 'content/capture.js', 'content/anchor.js', 'content/panel.css',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
].filter(filename => !storePackage || filename !== 'README.md');
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
const localParts = [], centralParts = [];
let offset = 0;
for (const filename of files) {
  const source = path.join(root, filename);
  const target = path.join(output, filename);
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(source, target);
  const data = await readFile(source);
  const compressed = deflateRawSync(data);
  const name = Buffer.from((storePackage ? '' : 'mindnote-extension/') + filename);
  const crc = crc32(data);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8);
  header.writeUInt16LE(0x21, 12); header.writeUInt32LE(crc, 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10);
  central.writeUInt16LE(0x21, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
  localParts.push(header, name, compressed);
  centralParts.push(central, name);
  offset += header.length + name.length + compressed.length;
}
const directory = Buffer.concat(centralParts);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
const archivePath = path.join(root, 'dist', storePackage ? 'mindnote-chrome-web-store.zip' : 'mindnote-extension.zip');
await writeFile(archivePath, Buffer.concat([...localParts, directory, end]));
console.log(`Ready to load unpacked: ${output}`);
console.log(`ZIP (${files.length} files): ${archivePath}`);
if (storePackage) console.log('Store ZIP layout prepared with manifest.json at root. Public account configuration and listing/privacy materials still need completion before submission.');
