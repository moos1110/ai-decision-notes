import fs from 'fs';
const raw = fs.readFileSync('网页实例.html','utf8');
let start = -1, pos = -1;
while ((pos = raw.indexOf('<main', pos + 1)) >= 0) {
  const end = raw.indexOf('</main>', pos);
  const seg = raw.slice(pos, end);
  if (seg.includes('data-chatgpt-search-unit-key')) { start = pos; break; }
}
const end = raw.indexOf('</main>', start) + '</main>'.length;
const mainHtml = raw.slice(start, end);
const out = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark" class="dark">
<head><meta charset="utf-8"><title>比较修仙游戏成熟度</title></head>
<body>
<div id="__next"><div class="relative flex max-h-full min-h-0 w-full flex-1 isolate">${mainHtml}</div>
<div id="composer-stub"><div contenteditable="true" class="ProseMirror" data-composer-markdown="true" role="textbox" aria-label="询问 ChatGPT"></div></div>
</div>
</body></html>`;
fs.writeFileSync('tests/fixtures/chatgpt-sample.html', out);
console.log('fixture bytes', out.length, '| main at', start);
console.log('has scroll container:', mainHtml.includes('thread-scroll-container'));
console.log('units:', (mainHtml.match(/data-chatgpt-search-unit-key=/g)||[]).length);
