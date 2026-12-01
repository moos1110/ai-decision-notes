/**
 * DOM → Markdown 转换器（面向 ChatGPT 的渲染结构，同时兼容标准 Markdown DOM）。
 * 只做结构还原，不做内容改写：代码块、列表、表格、引用、链接、粗体等保持原意。
 */

import { mediaPlaceholder, resolveMedia } from './media';
import { ACTION_SELECTOR, SITE_SKIP_SELECTOR } from './skip';

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'PATH',
  'BUTTON',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'HEAD',
]);

const HEADING = /^H([1-6])$/;

const KATEX_SELECTOR = '.katex, .katex-display, math';

/** 代码块容器：ChatGPT 的 data-d-component、DeepSeek 的 md-code-block、Gemini 的 code-block、千问的 qw-md-code */
const CODE_CONTAINER =
  '[data-d-component="code-block"], .md-code-block, code-block, .qw-md-code';

/** Gemini 的图片/视频卡：图片常被包在 <button> 里，通用 BUTTON 跳过会把图一起丢掉 */
const MEDIA_CONTAINER_SELECTOR = 'single-image, base-image, base-carousel, .image-container';

const EDITABLE_SELECTOR = '[contenteditable="true"], [contenteditable=""], [role="textbox"]';

function shouldSkip(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (el.matches(ACTION_SELECTOR)) return true;
  // 站点明确标记的非正文（Gemini 隐藏重复文本/代码头、DeepSeek 思考区、豆包操作栏等）
  if (el.matches(SITE_SKIP_SELECTOR)) return true;
  // 站点标记「复制时排除」的容器：只有内部没有块级正文时才整块跳过，防止属性被误用到正文容器
  if (el.getAttribute('data-markdown-copy') === 'exclude') {
    if (!el.querySelector('p, li, table, pre, blockquote, h1, h2, h3, h4, h5, h6')) return true;
  }
  if (el.hasAttribute('hidden')) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  const cls = el.getAttribute('class') ?? '';
  if (/(^|\s)sr-only(\s|$)/.test(cls)) return true;
  const comp = el.getAttribute('data-d-component');
  if (comp === 'favicon' || comp === 'icon') return true;
  return false;
}

function collapseInline(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').replace(/[ \t]{2,}/g, ' ');
}

function inlineText(el: Element): string {
  return collapseInline(el.textContent ?? '').trim();
}

function wrapInlineCode(text: string): string {
  const t = text.trim();
  if (!t) return '';
  const fence = t.includes('`') ? '``' : '`';
  const pad = t.startsWith('`') || t.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${t}${pad}${fence}`;
}

function renderMediaElement(el: Element): string {
  const info = resolveMedia(el);
  return info ? mediaPlaceholder(info) : '';
}

/** AI 生成图的 alt 常是一整段提示词，导出时截断，避免正文被几百字描述淹没 */
function shortAlt(raw: string | null): string {
  const text = (raw ?? '').replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return '图片';
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** 直接取图片卡里的 img，绕过「按钮里的图标一律跳过」的通用规则 */
function renderImageDirect(img: Element): string {
  const container = img.closest('[data-full-size-image-uri]');
  const src =
    img.getAttribute('src') ??
    container?.getAttribute('data-full-size-image-uri') ??
    '';
  if (!src || src.startsWith('data:') || /favicon|s2\/favicons/i.test(src)) return '';
  const alt = shortAlt(img.getAttribute('alt'));
  // 生成图是 blob: 临时地址，写进导出文件必然过期，按占位处理
  if (src.startsWith('blob:')) return alt === '图片' ? '[图片]' : `[图片：${alt}]`;
  return `![${alt}](${src})`;
}

function renderMediaContainer(el: Element): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  el.querySelectorAll('img').forEach((img) => {
    const md = renderImageDirect(img);
    if (!md || seen.has(md)) return;
    seen.add(md);
    parts.push(md);
  });
  const caption = el.querySelector('figcaption, .hero-caption');
  if (caption) {
    const text = renderInlineChildren(caption).trim();
    if (text) parts.push(text);
  }
  return parts.length ? `\n\n${parts.join('\n\n')}\n\n` : '';
}

function renderVideoCard(el: Element): string {
  const label = (el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
  const title = label.replace(/^播放视频[：:]\s*/, '').split(/[，,]/)[0].trim() || '视频';
  return `\n\n[视频：${title}]\n\n`;
}

/**
 * Gemini 工作模式（Remy）的交互卡：mini-app / inline-preview / svg-code-block。
 * 内部是跨域 blob 或 sandbox iframe，扩展读不到渲染树，只能输出带标题的占位，
 * 但必须保留标题，否则导出会整块消失。
 */
const INTERACTIVE_CARD_SELECTOR = 'mini-app, inline-preview, svg-code-block';

/** iframe 的通用标题（没有信息量），不要当成卡片名 */
const GENERIC_FRAME_TITLE = /^(预览|preview|preview window)$/i;

function textOfElement(el: Element | null): string {
  return el ? inlineText(el) : '';
}

function renderInteractiveCard(el: Element): string {
  if (el.tagName === 'SVG-CODE-BLOCK') return '\n\n[图表：SVG]\n\n';

  const rawFrameTitle = el.querySelector('iframe')?.getAttribute('title') ?? '';
  const frameTitle = GENERIC_FRAME_TITLE.test(rawFrameTitle.trim()) ? '' : rawFrameTitle;
  const title =
    el.tagName === 'MINI-APP'
      ? textOfElement(el.querySelector('.rrc-title')) || frameTitle
      : textOfElement(el.closest('immersive-entry-chip')).replace(/\s*导出\s*$/, '') || frameTitle;

  return `\n\n[交互组件${title ? `：${title}` : ''}]\n\n`;
}

/** 生成的文件卡只有预览表格 + 文件名，正文单元格不是内容 */
function renderGeneratedFile(el: Element): string {
  const named = Array.from(el.querySelectorAll('[title]'))
    .map((node) => (node.getAttribute('title') ?? '').trim())
    .find((value) => /\.(csv|xlsx?|docx?|pptx?|pdf|txt|json|md|zip)$/i.test(value));
  const fallback = textOfElement(el.querySelector('.title-container')).replace(/\s*导出\s*$/, '');
  return `\n\n[文件：${(named ?? fallback).trim() || '文件'}]\n\n`;
}

/** GLM 任务产出的文件卡：只取文件名 + 类型/大小，别把整段元信息拼进正文 */
function renderReportCard(el: Element): string {
  const name = textOfElement(el.querySelector('.file-name')) || textOfElement(el) || '文件';
  const type = textOfElement(el.querySelector('.file-type'));
  const size = textOfElement(el.querySelector('.file-size'));
  const meta = [type, size].filter(Boolean).join(' · ');
  const href = el.querySelector('a[href]')?.getAttribute('href') ?? '';
  const label = meta ? `${name}（${meta}）` : name;
  return href && !href.startsWith('javascript:')
    ? `\n\n[文件：${label}](${href})\n\n`
    : `\n\n[文件：${label}]\n\n`;
}

/** 问卷的选项在 <button> 里，会被通用规则跳过，这里显式取题干与选项 */
function renderQuestionnaire(el: Element): string {
  const title = textOfElement(el.querySelector('.step-title')) || '问卷';  const options = Array.from(el.querySelectorAll('.list-option-item'))
    .map((node) => inlineText(node))
    .filter(Boolean);
  return `\n\n${[`[交互问卷：${title}]`, ...options.map((option) => `- ${option}`)].join('\n')}\n\n`;
}

function texOf(el: Element): string {
  return (el.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? '').trim();
}

function renderKatexInline(el: Element): string {
  const tex = texOf(el);
  return tex ? `$${tex}$` : '[公式]';
}

function renderKatexBlock(el: Element): string {
  const tex = texOf(el);
  return tex ? `\n\n$$\n${tex}\n$$\n\n` : '\n\n[公式]\n\n';
}

function renderEditable(el: Element): string {
  const inner = renderChildren(el).trim();
  if (!inner) return '';
  return `\n\n> [可编辑模块]\n\n${inner}\n\n`;
}

/** figure：图片/视频可有多张（轮播），图注只输出一次 */
function renderFigure(el: Element): string {
  const nodes = Array.from(el.querySelectorAll('img, picture, video, iframe, canvas')).filter(
    (node) => !node.closest('figcaption'),
  );
  const collected: Element[] = [];
  const seenUrls = new Set<string>();
  const parts: string[] = [];

  for (const node of nodes) {
    if (collected.some((parent) => parent.contains(node))) continue;
    const info = resolveMedia(node);
    if (!info) continue;
    if (info.url) {
      if (seenUrls.has(info.url)) continue;
      seenUrls.add(info.url);
    }
    collected.push(node);
    parts.push(mediaPlaceholder(info));
  }

  const captionEl = el.querySelector('figcaption');
  const caption = captionEl ? renderInlineChildren(captionEl).trim() : '';
  if (caption) parts.push(caption);
  if (!parts.length) return renderChildren(el);
  return `\n\n${parts.join('\n\n')}\n\n`;
}

function renderInline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return collapseInline(node.nodeValue ?? '');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  if (shouldSkip(el)) return '';
  // 必须在 switch 前拦截：否则 mathml 与 katex-html 会被各递归一次，公式重复
  if (el.matches(KATEX_SELECTOR)) return renderKatexInline(el);
  // GLM 用自定义 <eq> 包裹公式；无 TeX annotation 时给占位，避免把 mathml 文本倒出来
  if (el.tagName === 'EQ') return renderKatexInline(el);

  const tag = el.tagName;
  switch (tag) {
    case 'BR':
      return '\n';
    case 'STRONG':
    case 'B': {
      const t = renderInlineChildren(el).trim();
      return t ? `**${t}**` : '';
    }
    case 'EM':
    case 'I': {
      const t = renderInlineChildren(el).trim();
      return t ? `*${t}*` : '';
    }
    case 'DEL':
    case 'S':
    case 'STRIKE': {
      const t = renderInlineChildren(el).trim();
      return t ? `~~${t}~~` : '';
    }
    case 'CODE':
      return wrapInlineCode(inlineText(el));
    case 'A': {
      if (el.hasAttribute('download')) return renderMediaElement(el);
      const href = el.getAttribute('href') ?? '';
      const text = renderInlineChildren(el).trim() || href;
      if (!href || href.startsWith('javascript:')) return text;
      if (text === href) return text;
      return `[${text}](${href})`;
    }
    case 'IMG':
    case 'PICTURE':
    case 'VIDEO':
    case 'AUDIO':
    case 'IFRAME':
    case 'CANVAS':
    case 'OBJECT':
    case 'EMBED':
      return renderMediaElement(el);
    case 'SUP': {
      const t = renderInlineChildren(el).trim();
      return t ? t : '';
    }
    default:
      return renderInlineChildren(el);
  }
}

function renderInlineChildren(el: Node): string {
  let out = '';
  el.childNodes.forEach((child) => {
    out += renderInline(child);
  });
  return out;
}

function fenceFor(text: string): string {
  return text.includes('```') ? '````' : '```';
}

/** 站点把语言放在代码块 banner / decoration / 预览工具条里，不在 <code class=language-*> 上 */
function languageHint(container: Element): string {
  const preview = container.closest('.code-preview');
  const raw =
    container.querySelector('.qw-md-code span.font-medium.mr-auto')?.textContent ??
    (container.matches('.qw-md-code')
      ? container.querySelector('span.font-medium.mr-auto')?.textContent
      : undefined) ??
    container.querySelector('.md-code-block-banner-wrap .d813de27, .md-code-block-banner .d813de27')
      ?.textContent ??
    container.querySelector('.code-block-decoration > span')?.textContent ??
    preview?.querySelector('.toolbar .title')?.textContent ??
    '';
  // 取第一个 token：避免站点把「Python 复制」这类操作文案写进围栏
  const first = raw.replace(/复制|下载|copy|download/gi, '').trim().split(/\s+/)[0] ?? '';
  return /^[\w+#.-]{1,20}$/.test(first) ? first.toLowerCase() : '';
}

/**
 * GLM 的代码块按行渲染（真实结构）：
 * .code-preview > .body > pre.code-pane > code > .code-line > (.line-number + .line-content)
 * 早期版本还有 pre.code-block > .code-line。
 * textContent 会把行号和缩进拼进代码，这里只取 .line-content 逐行还原。
 */
function codeLinesOf(el: Element): string | null {
  const pre = el.matches('pre')
    ? el
    : el.querySelector<HTMLElement>('pre.code-pane, pre.code-block');
  const host = pre ?? el;
  if (!host.querySelector('.line-content')) return null;
  const lines = Array.from(host.querySelectorAll('.code-line')).filter(
    (line) => !line.parentElement?.closest('.code-line'),
  );
  if (!lines.length) return null;
  return lines
    .map((line) => {
      const content = line.querySelector('.line-content');
      return (content ?? line).textContent?.replace(/\n$/, '') ?? '';
    })
    .join('\n');
}

/** 千问用 react-syntax-highlighter 渲染行号；克隆后剔除，避免数字被拼进代码 */
function codeTextOf(codeEl: Element): string {
  const clone = codeEl.cloneNode(true) as Element;
  clone
    .querySelectorAll('.react-syntax-highlighter-line-number, .linenumber')
    .forEach((node) => node.remove());
  return clone.textContent ?? '';
}

function renderCodeBlock(el: Element): string {
  const container = el.closest(CODE_CONTAINER) ?? el;
  const codeEl =
    el.tagName === 'PRE'
      ? (el.querySelector('code') ?? el)
      : (el.querySelector('pre code') ?? el.querySelector('pre') ?? el.querySelector('code') ?? el);
  const text = (codeLinesOf(el) ?? codeTextOf(codeEl)).replace(/^\n+|\n+$/g, '');
  if (!text.trim()) return '';
  const cls = `${codeEl.getAttribute('class') ?? ''} ${el.getAttribute('class') ?? ''}`;
  const lang =
    /(?:language|lang)-([\w+#.-]+)/.exec(cls)?.[1] ??
    el.getAttribute('data-language') ??
    codeEl.getAttribute('data-language') ??
    languageHint(container) ??
    '';
  const fence = fenceFor(text);
  return `\n\n${fence}${lang}\n${text}\n${fence}\n\n`;
}

function renderHeading(el: Element): string {
  const level = Number(HEADING.exec(el.tagName)?.[1] ?? 2);
  const text = renderInlineChildren(el).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return `\n\n${'#'.repeat(level)} ${text}\n\n`;
}

function renderList(el: Element, depth = 0): string {
  const ordered = el.tagName === 'OL';
  const start = Number(el.getAttribute('start') ?? '1') || 1;
  const items = Array.from(el.children).filter((c) => c.tagName === 'LI');
  const lines: string[] = [];

  items.forEach((li, i) => {
    const marker = ordered ? `${start + i}. ` : '- ';
    const indent = ' '.repeat(marker.length + depth * 2);
    const inner = renderChildren(li)
      .split('\n')
      .map((line) => line.replace(/[ \t]+$/g, ''))
      .filter((line) => line.trim().length > 0);
    if (!inner.length) return;
    lines.push(`${marker}${inner[0].trimStart()}`);
    for (const line of inner.slice(1)) lines.push(`${indent}${line.trimStart()}`);
  });

  if (!lines.length) return '';
  return `\n\n${lines.join('\n')}\n\n`;
}

function renderTable(el: Element): string {
  const rows = Array.from(el.querySelectorAll('tr'));
  if (!rows.length) return '';
  const matrix = rows
    .map((tr) =>
      Array.from(tr.children)
        .filter((c) => c.tagName === 'TD' || c.tagName === 'TH')
        .map((cell) =>
          renderChildren(cell)
            .replace(/\n+/g, ' ')
            .replace(/\|/g, '\\|')
            .replace(/\s{2,}/g, ' ')
            .trim(),
        ),
    )
    .filter((row) => row.length > 0);
  if (!matrix.length) return '';

  const width = Math.max(...matrix.map((r) => r.length));
  const padded = matrix.map((r) => [...r, ...Array(width - r.length).fill('')]);
  const header = padded[0];
  const body = padded.slice(1);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...body.map((r) => `| ${r.join(' | ')} |`),
  ];
  return `\n\n${lines.join('\n')}\n\n`;
}

function renderBlockquote(el: Element): string {
  const inner = renderChildren(el).trim();
  if (!inner) return '';
  const quoted = inner
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
  return `\n\n${quoted}\n\n`;
}

function renderChildren(parent: Node): string {
  let out = '';
  parent.childNodes.forEach((child) => {
    out += renderBlock(child);
  });
  return out;
}

const WRITING_OPEN = /:::writing\{[^}]*\}/g;

/**
 * ChatGPT 的可编辑模块在未渲染时是一段 Markdown 源码裸文本：
 *   :::writing{variant="document" id="..."}
 *   # 标题
 *   ...
 *   :::
 * 导出时去掉包裹 token，保留正文与换行；不要走 collapseInline，否则整篇会被压成一行。
 */
export function stripDirectives(text: string): string {
  return text
    .replace(WRITING_OPEN, '')
    .replace(/^[ \t]*:::[ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function renderBlock(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue ?? '';
    if (!text.trim()) return '';
    if (text.includes(':::writing')) return `\n\n${stripDirectives(text)}\n\n`;
    return collapseInline(text);
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  if (shouldSkip(el)) return '';

  // Gemini 交互卡与生成文件：内部是 iframe / 表格预览，整块占位，避免内部结构被误导出
  if (el.matches(INTERACTIVE_CARD_SELECTOR)) return renderInteractiveCard(el);
  if (el.matches('generated-file')) return renderGeneratedFile(el);
  if (el.matches('.report-card') && el.querySelector('.file-name')) return renderReportCard(el);
  if (el.matches('questionnaire')) return renderQuestionnaire(el);
  // GLM 代码预览：整块成一段围栏，工具栏里的语言/复制按钮不再被遍历
  if (el.matches('.code-preview') && el.querySelector('pre.code-pane')) return renderCodeBlock(el);

  // Gemini 图片/视频卡：图片常被包在 button 里，必须在通用 BUTTON 跳过之前处理
  if (el.matches(MEDIA_CONTAINER_SELECTOR)) {
    const media = renderMediaContainer(el);
    if (media) return media;
  }
  if (el.matches('base-video, .base-video-card')) return renderVideoCard(el);

  // 消息里的可编辑写作块：导出正文，但只打一次标记；输入框不在正文根内，不会走到这里
  if (el.matches(EDITABLE_SELECTOR)) {
    if (el.parentElement?.closest(EDITABLE_SELECTOR)) return renderChildren(el);
    return renderEditable(el);
  }

  const tag = el.tagName;
  if (el.matches(KATEX_SELECTOR)) return renderKatexBlock(el);
  if (tag === 'EQ') return `\n\n${renderKatexInline(el)}\n\n`;
  if (HEADING.test(tag)) return renderHeading(el);
  switch (tag) {
    case 'P':
      return `\n\n${renderInlineChildren(el).trim()}\n\n`;
    case 'UL':
    case 'OL':
      return renderList(el);
    case 'PRE':
      return renderCodeBlock(el);
    case 'TABLE':
      return renderTable(el);
    case 'BLOCKQUOTE':
      return renderBlockquote(el);
    case 'HR':
      return '\n\n---\n\n';
    case 'BR':
      return '\n';
    case 'IMG':
    case 'PICTURE':
    case 'VIDEO':
    case 'AUDIO':
    case 'IFRAME':
    case 'CANVAS':
    case 'OBJECT':
    case 'EMBED': {
      const media = renderMediaElement(el);
      return media ? `\n\n${media}\n\n` : '';
    }
    case 'FIGURE':
      return renderFigure(el);
    case 'A':
      // 块级链接（常见于文件卡）：保留 href；下载链接由 renderInline → renderMediaElement 处理
      return `\n\n${renderInline(el).trim()}\n\n`;
    case 'DETAILS': {
      const parts: string[] = [];
      el.childNodes.forEach((child) => {
        if (child.nodeType === Node.ELEMENT_NODE && (child as Element).tagName === 'SUMMARY') return;
        parts.push(renderBlock(child));
      });
      const body = parts.join('').trim();
      return body ? `\n\n${body}\n\n` : '';
    }
    case 'FIGCAPTION':
      return `\n\n${renderInlineChildren(el).trim()}\n\n`;
    default:
      // DIV / 自定义元素等容器：递归渲染，不额外增加空行，避免嵌套结构产生大量空行
      if (el.matches(CODE_CONTAINER)) {
        // DeepSeek 的 Mermaid 只有渲染后的 SVG、没有源码 <pre>
        if (el.querySelector('svg.mermaid-svg') && !el.querySelector('pre')) return '\n\n[图表：Mermaid]\n\n';
        return renderCodeBlock(el);
      }
      return renderChildren(el);
  }
}

export function domToMarkdown(root: Element | null): string {
  if (!root) return '';
  const raw = renderChildren(root);
  return finalizeMarkdown(raw);
}

export function finalizeMarkdown(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 选区片段转换为 Markdown（用于「整理后表述」的辅助填充等场景） */
/** 选区只截到表格的一部分时，浏览器给出的 <tr> 会脱离 <table>，这里补回表格结构 */
function wrapLooseTableRows(root: HTMLElement): void {
  const looseRows = Array.from(root.querySelectorAll('tr')).filter((row) => !row.closest('table'));
  for (const row of looseRows) {
    if (!root.contains(row)) continue;
    const parent = row.parentNode;
    if (!parent) continue;

    let first: Element = row;
    while (first.previousElementSibling && first.previousElementSibling.tagName === 'TR') {
      first = first.previousElementSibling;
    }
    if (first !== row) continue;

    const group: Element[] = [];
    let current: Element | null = first;
    while (current && current.tagName === 'TR') {
      group.push(current);
      current = current.nextElementSibling;
    }

    const table = document.createElement('table');
    const tbody = document.createElement('tbody');
    table.appendChild(tbody);
    parent.insertBefore(table, first);
    group.forEach((item) => tbody.appendChild(item));
  }
}

export function fragmentToMarkdown(fragment: DocumentFragment): string {
  const holder = document.createElement('div');
  holder.appendChild(fragment.cloneNode(true));
  wrapLooseTableRows(holder);
  return domToMarkdown(holder);
}
