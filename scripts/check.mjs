import { readFile, readdir, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
const references = [manifest.background.service_worker, manifest.action.default_popup, manifest.options_page, ...Object.values(manifest.icons)];
for (const group of manifest.web_accessible_resources || []) references.push(...group.resources.filter(resource => !resource.includes('*')));
for (const filename of references) await access(path.join(root, filename));
async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (['.git','.tmp','dist','node_modules'].includes(entry.name)) continue;
    const filename = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(filename));
    else files.push(filename);
  }
  return files;
}
const files = await walk(root);
for (const filename of files.filter(file => /\.(?:js|mjs)$/.test(file))) {
  const result = spawnSync(process.execPath, ['--check', filename], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr || `Invalid JavaScript: ${filename}`);
}
for (const filename of files.filter(file => file.endsWith('.html'))) {
  const html = await readFile(filename, 'utf8');
  if (!/<meta\s+charset=["']utf-8["']/i.test(html)) throw new Error(`Missing UTF-8 charset: ${filename}`);
  for (const match of html.matchAll(/(?:src|href)=["']([^"'#]+)["']/g)) {
    const target = match[1];
    if (/^(?:https?:|mailto:)/.test(target)) continue;
    await access(path.resolve(path.dirname(filename), target));
  }
}
console.log(`Verified Manifest V3, HTML references, icons and ${files.filter(file => /\.(?:js|mjs)$/.test(file)).length} JavaScript files.`);
