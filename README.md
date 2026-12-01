# AI 对话决策摘要

> 在网页 AI 聊天里划词确认观点，把「认可 / 否定 / 待讨论」沉淀成可累积、可跨平台接续的 Markdown。

**AI 对话决策摘要**是一个 Chrome / Edge 浏览器扩展（Manifest V3）。它不修改任何客户端，也不调用模型 API，只在网页 AI 聊天里工作：你像平时一样读回复，顺手划词、点一个态度；插件把「你对哪个观点是什么态度」记录下来，连同聊天记录导出，或直接挂到下一个 AI 的新对话里。

它不是普通的聊天记录导出工具。核心是「**用户对具体观点的真实态度**」这一层信息，聊天记录只是佐证。

> 当前版本：1.0.1。仓库仅保留该版本的源码与发布包，不包含历史版本。

<p align="center">
  <img src="https://img.shields.io/badge/status-stable-2ea44f" alt="Status">
  <img src="https://img.shields.io/badge/Chrome-MV3-4285F4" alt="Chrome">
  <img src="https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey" alt="License">
</p>

<p align="center"><img src="docs/images/hero-overview.png" alt="AI 对话决策摘要：网页对话与右侧决策面板"></p>

## 它解决的真实问题

和 AI 聊得越深，越容易遇到四件事：

- **表态成本太高**：模型一直在出方案，你想明确「这个认可、这个不认可、这个还要再讨论」，每次都得引用或复制一段话再解释一遍。
- **上下文越聊越脏**：聊到后面，干扰内容越来越多，模型质量开始下降；但直接新开对话，又会丢掉前面已经确认的结论。
- **换 AI 迁移麻烦**：换一个模型继续聊，只能手动复制粘贴，或者从头再讲一遍背景。
- **客户端改不动**：厂商客户端的前端封闭，注入方案需要持续维护，成本高、可控性差。

这个扩展把「读回复」变成一次轻量的决策记录：划一段话，点一个态度，插件在网页原文上标色，并在右侧面板生成卡片。需要继续聊时，导出 Markdown 或让插件把文件挂到新对话，下一个 AI 能直接看到你的认可、否定和开放问题。

## 典型场景

1. 你有一个突发奇想、一个构思或一个方向，开始和 AI 深入探讨；
2. 聊到关键观点时，直接划词标记 `✅ 认可`、`◉ 还行`、`💬 待讨论` 或 `❌ 不认可`；
3. 当上下文开始污染、模型开始重复或质量下降时，点击「新对话」；
4. 选择「仅摘要」「摘要 + 用户消息」或「完整聊天记录」，把文件挂到新对话，继续聊；
5. 下次再新开对话时，新文件会自动包含此前挂载的 Markdown 全文；也可以选择挂到另一个 AI 平台。

## 为什么是网页插件

- **不碰客户端前端**：不注入桌面客户端，不跟着厂商版本做持续适配；
- **不依赖模型 API**：不需要 API 额度，也不调用任何模型接口；
- **只读网页已渲染内容**：划词、导出、挂载都在网页端完成，不伪造请求；
- **可二次开发**：想改成客户端 / DSH 插件的人，可以按 CC BY-NC-SA 4.0 修改，并注明原作者与项目出处。

## 核心优势

- **划词即表态**：不用复制原文到输入框解释，四种态度直接记录在网页上。
- **给上下文降噪**：聊脏了可以带着摘要或完整记录新开对话，不必从头讲起。
- **三种导出模式**：只要结论、只要用户消息、或完整上下文，按场景选择。
- **多次挂载自动累积**：第二次挂载的 Markdown 已包含第一次挂载的全文，再接上本轮内容。
- **跨平台继续聊**：当前平台聊完后，新开对话时可以选择另一个 AI 平台并自动挂载。
- **本地数据管理**：摘要和聊天记录可以按会话删除，也可以导出到本地；支持备份恢复与删除撤销。
- **不自动发送**：挂载后停在输入框，由你检查后再发送。

## 30 秒安装

1. 打开 [最新 Release](https://github.com/moos1110/ai-decision-notes/releases/latest)，下载 release 里的 zip；
2. 解压到一个固定目录；
3. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启「开发者模式」；
4. 点击「加载已解压的扩展程序」，选择解压后的目录；
5. 刷新 AI 页面，按 `Ctrl+Shift+S`（macOS 为 `Command+Shift+S`）打开右侧面板。

> 本扩展不依赖 Chrome 应用商店；下载 Release zip 解压后加载即可，本地标注不会因替换文件而丢失。

## 怎么用

1. **划词**：在 AI 回复里选中一段你认为重要的文字；
2. **选态度**：点击工具栏里的 `✅ 认可`、`◉ 还行`、`💬 待讨论` 或 `❌ 不认可`；
3. **看沉淀**：网页原文出现颜色标记，右侧面板出现一张卡片，可以补充备注或「整理后表述」；
4. **该新开对话时**：当上下文开始变脏、模型开始重复，点「新对话」，选择摘要或完整记录挂载下去；文件不会自动发送。

<p align="center"><img src="docs/images/selection-toolbar.png" alt="划词后出现的四种态度工具栏"></p>

## 支持的平台

<div align="center">

| 平台 | 普通对话 | 工作模式 | 文件挂载 |
|---|---|---|---|
| ChatGPT | ✅ | — | ✅ |
| DeepSeek | ✅ | — | ✅ |
| Gemini | ✅ | Remy 工作模式 | ✅ |
| 豆包 | 聊天模式 | 云电脑模式 | ✅ |
| 智谱清言 | 普通对话 | 任务 / Agent | ✅ |
| 千问 | 普通聊天 | Go 工作模式 | ✅ |

</div>

> 页面结构变化可能导致选择器失效；遇到无法识别时，面板会给出明确提示，不会伪造内容。

## 三种导出模式

<div align="center">

| 模式 | 包含内容 | 适合场景 |
|---|---|---|
| **仅摘要** | 划词原文、四种态度、备注与整理后表述 | 只要决策结论，文件最短 |
| **摘要 + 用户消息** | 你的提问 + 全部标注，不含 AI 回复正文 | 想省 token，又需要保留自己的问题脉络 |
| **完整聊天记录** | 用户与 AI 全部消息 + 接续提示词 + 决策摘要 | 换 AI 继续聊，完整迁移上下文 |

</div>

导出格式为 UTF-8 Markdown；文件名、来源链接、记录时间等都可以在导出弹窗里开关。预览支持「原文 / 渲染」切换，复制和下载始终是完整 Markdown。

<p align="center"><img src="docs/images/export-options.png" alt="导出弹窗：三种模式、附加选项与文件名" width="560"></p>

## 跨 AI 接续

第一次把文件挂进新对话后，插件会记住「这段对话接续自哪份导出」。之后每次导出或新开对话挂载，都会把此前所有 Markdown 原文按时间顺序拼在新文件前面，再接上本轮内容：

```text
平台 A 第 1 段  →  平台 B 第 2 段  →  平台 C 第 3 段
                    ↓
新文件 = 第 1 段原文 + 第 2 段原文 + 第 3 轮内容
```

- 历史原文原样保留，不因为本轮选择「仅摘要」而被裁剪或重新摘要；
- 当前导出模式与附加选项只作用于本轮；
- 旧版本留下的、没有保存原文的链节点会按完整模式重建，并在文件里标注「旧版快照，无原文」；
- 接续链存在扩展域本地存储中，不依赖某一个 AI 站点的账号。

比如第一次挂载文件 A，聊完后第二次挂载文件 B；B 会包含 A 的全文，再接上本轮内容。之后每次新开对话都继续累积。

<p align="center">
  <img src="docs/images/new-chat-button.png" alt="点击面板顶部的「新对话」按钮" width="720"><br>
  <sub>① 点击面板顶部「新对话」</sub>
</p>
<p align="center">
  <img src="docs/images/new-chat-confirm.png" alt="新对话确认信息：导出模式、挂载目标与附加选项" width="360"><br>
  <sub>② 确认导出模式、挂载目标与附加选项</sub>
</p>
<p align="center">
  <img src="docs/images/attached-file.png" alt="文件已放入新对话输入框，不会自动发送" width="720"><br>
  <sub>③ 文件已放入输入框，不会自动发送</sub>
</p>

## 数据管理

数据管理弹窗只读取摘要与缓存，不读取网页正文；支持按标题/ID 搜索、按摘要或缓存筛选、按更新时间排序、打开对话、定位回原文。摘要与聊天记录可以按会话删除，也可以导出为 Markdown 保存到本地；备份/恢复与删除撤销都在本机完成。

<p align="center"><img src="docs/images/data-management.png" alt="数据管理：会话统计、筛选、备份与清理" width="640"></p>

## 项目结构

<div align="center">

| 路径 | 说明 |
|---|---|
| `src/adapters/` | 各 AI 站点的页面结构适配层，所有站点选择器集中在此 |
| `src/adapters/qianwen.ts` | 千问普通聊天/Go 任务路由、最终回复提取与附件挂载 |
| `src/adapters/glm.ts` | 智谱清言普通/任务会话、多 part 正文与代码行还原 |
| `src/core/collector.ts` | 消息 DOM 采集、Markdown 缓存与完整性统计 |
| `src/core/exporter.ts` | 三种导出模板、历史原文拼接与文件命名 |
| `src/core/continuation.ts` | 接续段标签、快照与计数工具 |
| `src/core/selection.ts` | 划词锚点、跨消息校验与重定位 |
| `src/core/markdown.ts` | marked + DOMPurify 渲染与表格/图片增强 |
| `src/storage/chain.ts` | 扩展域接续链节点、绑定与清理策略 |
| `src/storage/repository.ts` | 站点 IndexedDB 的摘要、消息和设置读写 |
| `src/content/store.ts` | 面板状态机、导出/挂载/备份流程编排 |
| `src/content/ui/` | Shadow DOM 面板、弹窗、卡片与高亮样式 |
| `src/background/xfer.ts` | 跨 AI 新标签页的一次性载荷投递与认领 |
| `tests/` | 适配器、导出、存储与真实 DOM 夹具的 Vitest 用例 |
| `scripts/e2e-*.mjs` | Playwright 真实浏览器验收脚本 |
| `manifest.json` | MV3 权限、站点匹配、快捷键与后台入口 |
| `icons/` | 扩展在 Chrome 工具栏和商店中使用的图标 |
| `vite.*.config.ts` | 内容脚本与 Service Worker 的独立构建配置 |

</div>

## 本地开发

```bash
npm ci
npm run typecheck
npm test
npm run build
```

构建产物在 `dist/`，可在 `chrome://extensions` 里用「加载已解压的扩展程序」加载。`npm run build` 同时会在根目录生成 `ai-decision-notes-<version>.zip`。

## 更多界面

<table align="center">
  <tr>
    <td align="center" width="30%" valign="top">
      <img src="docs/images/empty-state.png" alt="首次打开：空面板提示" width="220"><br>
      <sub>首次打开：空面板提示划词后出现四种态度按钮</sub>
    </td>
    <td align="center" width="70%" valign="top">
      <img src="docs/images/settings-panel.png" alt="设置：主题、网页标记方式与导出偏好" width="460"><br>
      <sub>设置：主题、网页原文标记方式与导出偏好</sub>
    </td>
  </tr>
</table>

## 隐私

- 不调用平台内部接口，不伪造请求，不绕过权限；
- 不自动发送消息，不读取页面没有渲染出来的内容；
- 没有服务器、账号体系或云端同步，标注与缓存只存在浏览器本地；
- 导出的 Markdown 只包含你主动选择的内容。

## License

本项目采用 [CC BY-NC-SA 4.0](LICENSE)：禁止商业使用；允许修改与二次开发；必须注明原作者与项目出处；衍生作品需使用相同协议。

二次开发请保留以下署名与仓库链接：

`AI 对话决策摘要 by 霜天红叶 — https://github.com/moos1110/ai-decision-notes`

完整署名信息见 [NOTICE](NOTICE)。

## 友情链接

- [LINUX DO 社区](https://linux.do/)——新的理想型社区。
- [LINUX DO 开源推广说明](https://linux.do/t/topic/1776670)
