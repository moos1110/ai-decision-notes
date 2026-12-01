/**
 * 站点明确标记的非正文节点（思考过程、操作栏、代码头、隐藏重复文本等）。
 *
 * 只收录 ChatGPT 夹具中不存在的选择器：新增这些规则对 ChatGPT 是空集，
 * 不改变既有导出与锚点。所有站点共用一份，保证 Markdown 与文本索引口径一致。
 */
export const SITE_SKIP_SELECTORS = [
  // Gemini：无障碍重复文本（h5 在 .query-text 内部）、代码语言/按钮、表格页脚、追问建议、实体角标
  '.cdk-visually-hidden',
  '.code-block-decoration',
  '.table-footer',
  '.sequence-event-marker-container',
  'follow-up',
  'sup.ec-cue',
  // DeepSeek：思考过程与代码块 banner（语言/复制/下载）
  '.ds-think-content',
  '.md-code-block-banner-wrap',
  // 豆包：复制忽略标记、操作栏、思考、用时、应用卡、产物文件卡
  '[data-copy-ignore="true"]',
  '[data-visual-line-ignore]',
  '[data-testid="message_action_bar"]',
  '[data-testid="preamble-elapsed"]',
  '[data-testid="super-task-product"]',
  '[data-plugin-identifier^="block_type:10040"]',
  '[data-plugin-identifier^="block_type:10091"]',
  '[data-plugin-identifier^="block_type:10017"]',
  '[data-plugin-identifier^="block_type:10020"]',
  // 智谱清言 GLM：思考、工具调用、任务进度、操作条、来源条、未读分隔
  // 注意：不要跳过 .agent-output（内部 agent-output-text-entry 是任务正文）
  // 也不要跳过 .report-card / .part-bubble-container--report（任务产出）
  '.think-part',
  '.thinking-group',
  '.think-header',
  '.tool-calls-part-container',
  '.todo-card',
  '.message-toolbar',
  '.assistant-message-item__actions',
  '.assistant-message-item__header',
  '.assistant-message-item__thinking-text',
  '.source-list-container',
  '.intervene-part',
  '.chat-list__unread-divider',
  '.markdown-table-copy',
  '.code-preview .toolbar',
  '.report-card .file-meta',
  // 千问：表格 sticky 重复表头（aria-hidden）与表格操作条
  '.qw-table-v2-sticky-header',
  '.qw-table-v2-actions',
];

export const SITE_SKIP_SELECTOR = SITE_SKIP_SELECTORS.join(', ');

/**
 * 操作栏 / 工具栏：不是正文。
 *
 * 不能用裸的 `[class*="message-actions"]`：Gemini 把同名字符串用在了两个正文侧的位置上——
 *  - `hide-from-message-actions`：交互卡、问卷、sequence 标题的包装（工作模式 22 处）；
 *  - `message-actions-hover-boundary`：`.conversation-container` 自己（整条消息，工作模式 3 处）。
 * 裸匹配会让整条消息既导不出、也划不了词。这里只放行这两个变体，
 * `only-show-to-message-actions`（message-actions 里的隐藏副本）仍然跳过。
 */
export const ACTION_SELECTOR = [
  '[role="toolbar"]',
  '[class*="block-actions"]',
  '[class*="message-actions"]:not([class*="hide-from-message-actions"]):not([class*="message-actions-hover-boundary"])',
  '[data-block-actions]',
].join(', ');
