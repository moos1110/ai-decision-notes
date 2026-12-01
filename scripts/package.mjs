import fs from 'node:fs';
import path from 'node:path';

const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
fs.copyFileSync(path.join('src', 'popup', 'popup.html'), path.join('dist', 'popup.html'));
const required = ['content.js', 'background.js', 'popup.js', 'popup.html'];
const missing = required.filter((file) => !fs.existsSync(path.join('dist', file)));
if (missing.length) {
  console.error('构建产物缺失：', missing.join(', '));
  process.exit(1);
}

fs.copyFileSync('manifest.json', path.join('dist', 'manifest.json'));

const iconsDir = path.join('dist', 'icons');
fs.mkdirSync(iconsDir, { recursive: true });
for (const file of fs.readdirSync('icons')) {
  fs.copyFileSync(path.join('icons', file), path.join(iconsDir, file));
}

// 简单 Manifest 校验，避免打包出不可加载的扩展
const errors = [];
if (manifest.manifest_version !== 3) errors.push('manifest_version 必须为 3');
for (const size of ['16', '32', '48', '128']) {
  if (!fs.existsSync(path.join(iconsDir, `icon${size}.png`))) errors.push(`缺少图标 icon${size}.png`);
}
for (const script of manifest.content_scripts ?? []) {
  for (const file of script.js ?? []) {
    if (!fs.existsSync(path.join('dist', file))) errors.push(`content_scripts 缺少文件：${file}`);
  }
}
if (manifest.action?.default_popup && !fs.existsSync(path.join('dist', manifest.action.default_popup))) {
  errors.push(`action.default_popup 缺少文件：${manifest.action.default_popup}`);
}
if (errors.length) {
  console.error('Manifest 校验失败：\n' + errors.map((e) => ` - ${e}`).join('\n'));
  process.exit(1);
}

const files = fs
  .readdirSync('dist', { recursive: true })
  .map((file) => path.join('dist', file))
  .filter((file) => fs.statSync(file).isFile());

let total = 0;
console.log('\n📦 构建产物 dist/');
for (const file of files.sort()) {
  const size = fs.statSync(file).size;
  total += size;
  console.log(`  ${String((size / 1024).toFixed(1)).padStart(7)} KB  ${path.relative('dist', file)}`);
}
console.log(`  ${'—'.repeat(7)}`);
console.log(`  ${String((total / 1024).toFixed(1)).padStart(7)} KB  合计`);
console.log(`\n✅ 可在 Chrome / Edge「加载已解压的扩展程序」中选择：${path.resolve('dist')}\n`);
