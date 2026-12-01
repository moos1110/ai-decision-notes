/**
 * 从真实 GLM 任务会话快照裁剪测试夹具。
 * 用法：node scripts/extract-glm-fixture.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { load } from 'cheerio';

const SRC = path.resolve('各个AI进行适配/GLM/AgentMore - 智谱清言 _ 多 Agent 云端协作平台.html');
const OUT = path.resolve('tests/fixtures/glm-chat-sample.html');

const $ = load(fs.readFileSync(SRC, 'utf8'));

// 1) 去掉脚本/样式/图标
$('script, style, link, noscript, template, svg, path').remove();

// 2) 去掉 Angular/Vue 生成属性
$('*').each((_, el) => {
  if (!el.attribs) return;
  for (const key of Object.keys(el.attribs)) {
    if (/^data-v-/.test(key) || /^_ng/.test(key) || key === 'style' || key === 'jslog') {
      delete el.attribs[key];
    }
  }
});

// 3) 图片只保留正文里的内容图；头像/logo/data 图标全部删掉
$('img').each((_, el) => {
  const $el = $(el);
  const alt = $el.attr('alt') ?? '';
  const inBody = $el.closest('.markdown-body').length > 0;
  if (!inBody || /logo|GLM|avatar/i.test(alt)) {
    $el.remove();
    return;
  }
  $el.attr('src', 'https://sfile.chatglm.cn/demo/bookstore.jpg');
});

// 4) iframe 改为可读的 https 地址，避免快照相对路径被当成站内页面加载
$('iframe').each((_, el) => {
  $(el).attr('src', 'https://sfile.chatglm.cn/widget/demo.html');
});

const rows = $('.chat-list__message-row');
if (rows.length < 4) throw new Error(`unexpected rows: ${rows.length}`);

// 5) 第一条助手只留 4 个 part（intro / 代码+表格+公式 / widget / 图片）+ 报告卡
const ai1 = $(rows.get(1));
const containers1 = ai1.find('.message-content-wrapper > .part-bubble-container');
const keep1 = new Set([0, 1, 2, 14]);
containers1.each((i, el) => {
  if (!keep1.has(i)) $(el).remove();
});
const reports1 = ai1.find('.report-container');
reports1.each((i, el) => {
  if (i > 0) $(el).remove();
});

// 6) 第二条助手只留 intro + 收尾表格，报告卡只留一张
const ai2 = $(rows.get(3));
const containers2 = ai2.find('.message-content-wrapper > .part-bubble-container');
const keep2 = new Set([0, 13]);
containers2.each((i, el) => {
  if (!keep2.has(i)) $(el).remove();
});
const reports2 = ai2.find('.report-container');
reports2.each((i, el) => {
  if (i > 0) $(el).remove();
});

// 7) 侧栏只留选中行
const selected = $('.sidebar-recent__row--selected[aria-label]').first();

// 8) composer 取真实节点
const footer = $('.chat-footer').first();

const html = `<!doctype html>
<!--
  真实快照裁剪夹具：来自
  各个AI进行适配/GLM/AgentMore - 智谱清言 _ 多 Agent 云端协作平台.html
  保留 2 轮 4 条消息、data-message-* 属性、代码预览、表格、公式、widget、报告卡与内容图。
  已删除其余 24 个 part、重复报告卡、头像/logo、脚本与内联样式。
-->
<html lang="zh-CN" data-theme="light">
  <head>
    <meta charset="utf-8" />
    <title>AgentMore - 智谱清言 | 多 Agent 云端协作平台</title>
  </head>
  <body>
    <div id="app">
      <div class="app-shell-page h-screen">
        <aside class="sidebar-shell">
          <section class="sidebar-recent">
            ${$.html(selected)}
          </section>
        </aside>
        <div class="layout-main">
          <div class="chat-wrapper">
            <div class="chat-container-layout">
              <div class="chat-list">
                <div class="messages-wrapper">
                  ${$.html(rows.get(0))}
                  ${$.html(rows.get(1))}
                  ${$.html(rows.get(2))}
                  ${$.html(rows.get(3))}
                </div>
              </div>
            </div>
            ${$.html(footer)}
          </div>
        </div>
      </div>
    </div>
  </body>
</html>
`;

fs.writeFileSync(OUT, html, 'utf8');
console.log('bytes:', Buffer.byteLength(html));
