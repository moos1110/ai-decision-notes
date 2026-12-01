import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * 生成 Chrome 可以直接解压加载的 zip。
 *
 * 不能使用 PowerShell 5.1 的 Compress-Archive：它会在 local file header 里写入反斜杠
 * （icons\icon16.png），而 Chrome 按 local header 解压，结果得到一堆带反斜杠的文件名，
 * 找不到 icons/ 目录，报 "Could not load icon 'icons/icon16.png'"。
 *
 * 这里手写 zip：统一使用 `/`、显式写入目录条目、UTF-8 文件名标记。
 */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, date: day };
}

function collect(root) {
  const entries = [];
  const walk = (dir, prefix) => {
    const items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const full = path.join(dir, item.name);
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        entries.push({ name: `${name}/`, dir: true });
        walk(full, name);
      } else {
        entries.push({ name, dir: false, data: fs.readFileSync(full) });
      }
    }
  };
  walk(root, '');
  return entries;
}

function buildZip(rootDir) {
  const entries = collect(rootDir);
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = dosDateTime(new Date());

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = entry.dir ? Buffer.alloc(0) : entry.data;
    const compressed = entry.dir ? Buffer.alloc(0) : zlib.deflateRawSync(raw, { level: 9 });
    const crc = entry.dir ? 0 : crc32(raw);
    const method = entry.dir ? 0 : 8;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(now.time, 10);
    local.writeUInt16LE(now.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(now.time, 12);
    cd.writeUInt16LE(now.date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    // 注意：0o100644 << 16 会溢出成负数，必须用乘法后再转无符号
    cd.writeUInt32LE(((entry.dir ? 0o40755 : 0o100644) * 0x10000 + (entry.dir ? 0x10 : 0)) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nameBuf]));

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuf, end]);
}

/** 打包后自检：local header 必须使用 `/`，且目录条目存在 */
function verify(zipBuffer, required) {
  const errors = [];
  for (const name of required) {
    const buf = Buffer.from(name, 'utf8');
    if (zipBuffer.indexOf(buf) < 0) errors.push(`zip 中缺少 ${name}`);
  }
  if (zipBuffer.includes(Buffer.from('icons\\', 'utf8'))) errors.push('zip 中存在反斜杠路径');
  return errors;
}

const rootDir = path.resolve('dist');
if (!fs.existsSync(rootDir)) {
  console.error('dist 不存在，请先运行 npm run build');
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
const outFile = path.resolve(`ai-decision-notes-${manifest.version}.zip`);

const buffer = buildZip(rootDir);
const errors = verify(buffer, [
  'manifest.json',
  'content.js',
  'background.js',
  'popup.html',
  'popup.js',
  'icons/icon16.png',
  'icons/icon128.png',
]);
if (errors.length) {
  console.error('打包自检失败：\n' + errors.map((e) => ` - ${e}`).join('\n'));
  process.exit(1);
}

fs.writeFileSync(outFile, buffer);
console.log(`📦 ${path.basename(outFile)}  ${(buffer.length / 1024).toFixed(1)} KB（路径分隔符 /，含目录条目）`);
