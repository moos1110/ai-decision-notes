import { useEffect, useMemo, useRef, useState } from 'react';
import { ATTACH_TARGETS } from '../../adapters/targets';
import { hopCounts, hopLabel } from '../../core/continuation';
import { buildFilename } from '../../core/exporter';
import { DEFAULT_EXPORT_OPTIONS } from '../../shared/constants';
import type { ExportMode, ExportOptions } from '../../shared/types';
import type { AppState, AppStore } from '../store';
import { MarkdownView } from './Markdown';
import { useDialogFocus } from './useDialogFocus';

interface Props {
  state: AppState;
  store: AppStore;
  /** download = 导出下载；attach = 在新对话中挂载文件（不发送） */
  intent?: 'download' | 'attach';
}

const OPTION_ITEMS: { key: keyof ExportOptions; label: string; modes?: ExportMode[] }[] = [
  { key: 'includeNotes', label: '用户备注' },
  { key: 'includeMessageIndex', label: '来源编号' },
  { key: 'includeTime', label: '记录时间' },
  { key: 'includeUrl', label: '原始链接' },
  { key: 'includeRefined', label: '整理后表述' },
  { key: 'includePrompt', label: '接续提示词', modes: ['user', 'full'] },
];

/** 预览最多渲染的字符数：超出部分只提示，复制仍用完整内容 */
const PREVIEW_LIMIT = 300_000;

/** clipboard API 失败时（权限 / 非安全上下文）用隐藏 textarea 回退 */
function fallbackCopy(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/** 三段式模式切换的标题与一句话说明，替代三张长描述卡片 */
const EXPORT_MODES: { key: ExportMode; title: string; note: string }[] = [
  { key: 'summary', title: '仅摘要', note: '只导出划词标注与态度，不含聊天记录。' },
  { key: 'user', title: '摘要 + 用户消息', note: '导出你发送的消息与标注，不含 AI 回复正文。' },
  { key: 'full', title: '完整聊天记录', note: '导出全部消息，并附带接续提示词与决策摘要。' },
];

export function ExportDialog({ state, store, intent = 'download' }: Props) {
  const dialogRef = useDialogFocus<HTMLDivElement>();
  // 设置里选择「记住上一次」时沿用上次导出；否则回到默认值（完整记录 + 全选）
  const [options, setOptions] = useState<ExportOptions>(() =>
    state.settings.rememberExportOptions
      ? { ...state.settings.exportOptions }
      : { ...DEFAULT_EXPORT_OPTIONS },
  );
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  // 预览有「原文 / 渲染」两种视图，同一份生成的文本只切换展示方式
  const [previewView, setPreviewView] = useState<'raw' | 'rendered'>('raw');
  // 预览按需生成：缓存完整内容与文件名，复制不受预览截断影响
  const previewCache = useRef<{ content: string; filename: string } | null>(null);
  const previewSeq = useRef(0);
  const generatingPreview = useRef(false);
  const [targetId, setTargetId] = useState(() =>
    ATTACH_TARGETS.some((target) => target.id === state.platform) ? state.platform : ATTACH_TARGETS[0].id,
  );

  // 接续链可能异步到位：链一出现就按绑定状态初始化勾选，用户手动改过之后不再覆盖
  const chain = state.chain;
  const [inherit, setInherit] = useState(() => chain?.enabled ?? true);
  const inheritTouched = useRef(false);
  useEffect(() => {
    if (inheritTouched.current) return;
    setInherit(chain?.enabled ?? true);
  }, [chain?.enabled, chain?.nodeId]);

  // 选项或接续开关变化后，旧预览不再对应当前设置：缓存失效并收起
  useEffect(() => {
    previewSeq.current += 1;
    previewCache.current = null;
    generatingPreview.current = false;
    setPreviewOpen(false);
    setPreviewText(null);
    setPreviewBusy(false);
    setPreviewView('raw');
  }, [options, inherit]);

  // 新节点把统计写在 stats 里、messages/annotations 可能为空，统一走 hopCounts
  const hopStats = useMemo(() => {
    return (chain?.hops ?? []).reduce(
      (acc, hop) => {
        const countsHop = hopCounts(hop);
        return {
          count: acc.count + 1,
          messages: acc.messages + countsHop.messages,
          annotations: acc.annotations + countsHop.annotations,
        };
      },
      { count: 0, messages: 0, annotations: 0 },
    );
  }, [chain]);

  const report = state.completeness;
  const isCrossTarget = targetId !== state.platform;
  const targetName = ATTACH_TARGETS.find((target) => target.id === targetId)?.name ?? targetId;
  const counts = useMemo(() => {
    const base: Record<string, number> = { accept: 0, ok: 0, discuss: 0, reject: 0 };
    state.annotations.forEach((a) => {
      base[a.attitude] += 1;
    });
    return base;
  }, [state.annotations]);

  // 「摘要 + 用户消息」至少要有一点用户内容；历史原文不参与本轮模式判断
  const userMessageCount = useMemo(
    () => state.messages.filter((message) => message.role === 'user').length,
    [state.messages],
  );

  const filename = useMemo(
    () =>
      buildFilename({
        conversation: {
          id: state.conversationId,
          platform: state.platform,
          title: state.title,
          url: state.url,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        messages: state.messages,
        annotations: state.annotations,
        options,
        promptTemplate: state.settings.promptTemplate,
      }),
    [state.conversationId, state.title, state.url, state.messages, state.annotations, options, state.settings.promptTemplate],
  );

  // 仅摘要模式必须有标注；用户消息模式至少要有一条用户消息或标注；
  // 含聊天记录的模式在记录不完整时必须先确认
  const blocked =
    (options.mode === 'summary' && !state.annotations.length) ||
    (options.mode === 'user' && !state.annotations.length && !userMessageCount) ||
    (options.mode !== 'summary' && !report.complete && !acknowledged);

  const setMode = (mode: ExportOptions['mode']) => {
    setOptions((prev) => ({ ...prev, mode }));
  };

  const toggle = (key: keyof ExportOptions) => {
    setOptions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const run = async () => {
    setBusy(true);
    try {
      if (intent === 'attach') await store.startNewChat(options, targetId, inherit);
      else await store.exportNow(options, inherit);
    } finally {
      setBusy(false);
    }
  };

  /** 按需生成预览内容（同一份选项只生成一次）；并发点击时忽略重复请求 */
  const ensurePreview = async (): Promise<{ content: string; filename: string } | null> => {
    if (previewCache.current) return previewCache.current;
    if (generatingPreview.current) return null;
    generatingPreview.current = true;
    const seq = ++previewSeq.current;
    setPreviewBusy(true);
    try {
      const result = await store.previewExport(options, inherit);
      if (seq !== previewSeq.current) return null;
      previewCache.current = result;
      setPreviewText(result.content);
      return result;
    } catch {
      if (seq === previewSeq.current) store.notify('预览生成失败，请重试', 'error');
      return null;
    } finally {
      if (seq === previewSeq.current) setPreviewBusy(false);
      generatingPreview.current = false;
    }
  };

  const togglePreview = async () => {
    if (previewOpen) {
      setPreviewOpen(false);
      return;
    }
    setPreviewOpen(true);
    setPreviewView('raw');
    if (!previewCache.current && !(await ensurePreview())) setPreviewOpen(false);
  };

  const copyText = async (text: string, success: string) => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = fallbackCopy(text);
    }
    if (ok) store.notify(success);
    else store.notify('复制失败，请手动选择', 'error');
  };

  const copyContent = async () => {
    const result = previewCache.current ?? (await ensurePreview());
    if (!result) return;
    await copyText(result.content, '已复制全文');
  };

  return (
    <div
      className="aidn-overlay"
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (intent === 'attach') store.closeNewChat();
        else store.closeExport();
      }}
    >
      <div
        className="aidn-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导出对话与决策记录"
        ref={dialogRef}
        tabIndex={-1}
      >
        <div className="aidn-dialog__head">
          <div>
            <div className="aidn-dialog__title">
              {intent === 'attach' ? '在新对话中继续' : '导出对话与决策记录'}
            </div>
            <div className="aidn-hint">
              共 {state.annotations.length} 条标注 · ✅ {counts.accept} · ◉ {counts.ok} · 💬 {counts.discuss} · ❌ {counts.reject}
            </div>
          </div>
          <button
            type="button"
            className="aidn-icon-btn aidn-dialog__close"
            onClick={() => (intent === 'attach' ? store.closeNewChat() : store.closeExport())}
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <div className="aidn-dialog__body">
          <div className="aidn-section">导出模式</div>

          <div className="aidn-mode-switch" role="radiogroup" aria-label="导出模式">
            {EXPORT_MODES.map((item) => (
              <label
                key={item.key}
                className="aidn-mode"
                data-active={options.mode === item.key}
                title={item.note}
              >
                <input
                  type="radio"
                  name="aidn-mode"
                  checked={options.mode === item.key}
                  onChange={() => setMode(item.key)}
                />
                <span className="aidn-mode__title">{item.title}</span>
              </label>
            ))}
          </div>
          <div className="aidn-mode-note">
            {EXPORT_MODES.find((item) => item.key === options.mode)?.note}
          </div>

          {chain && chain.hops.length ? (
            <>
              <div className="aidn-section">接续上下文</div>
              <label className="aidn-check">
                <input
                  type="checkbox"
                  checked={inherit}
                  onChange={() => {
                    inheritTouched.current = true;
                    setInherit((value) => !value);
                  }}
                />
                继承此前 {hopStats.count} 段对话（{hopStats.messages} 条消息 · {hopStats.annotations} 条标注）
              </label>
              <div className="aidn-chain-list" data-off={!inherit}>
                {chain.hops.map((hop, index) => {
                  const countsHop = hopCounts(hop);
                  return (
                    <div className="aidn-chain-list__row" key={`${hop.conversation.id}-${index}`}>
                      <span className="aidn-chain-list__label">{hopLabel(index, hopStats.count + 1)}</span>
                      <span className="aidn-chain-list__title" title={hop.conversation.title}>
                        {hop.conversation.title}
                      </span>
                      <span className="aidn-chain-list__meta">
                        {countsHop.messages} 条 · {countsHop.annotations} 标注
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="aidn-hint" style={{ marginTop: 4 }}>
                {chain.source === 'attachment'
                  ? '已按文件名识别为接续来源。'
                  : '由「新对话」挂载自动记录。'}
                历史原文按时间顺序原样保留，导出模式仅作用于本轮对话。
                {chain.truncated ? ' 较早记录已清理，只继承最近部分。' : ''}
              </div>
              <div className="aidn-hint" style={{ marginTop: 4 }}>
                历史段不再重新摘要；仅摘要模式只生成本轮摘要。
              </div>
            </>
          ) : null}

          {intent === 'attach' ? (
            <>
              <div className="aidn-section">挂载到</div>
              {ATTACH_TARGETS.map((target) => (
                <label key={target.id} className="aidn-choice" data-active={targetId === target.id} data-compact="true">
                  <input
                    type="radio"
                    name="aidn-target"
                    checked={targetId === target.id}
                    onChange={() => setTargetId(target.id)}
                  />
                  <div className="aidn-choice__body">
                    <div className="aidn-choice__title">
                      {target.id === state.platform ? `当前网页（${target.name}）` : target.name}
                    </div>
                    <div className="aidn-choice__desc">
                      {target.id === state.platform
                        ? '当前页面 · 不会自动发送'
                        : '新标签页 · 不会自动发送'}
                    </div>
                  </div>
                </label>
              ))}
            </>
          ) : null}

          <div className="aidn-section">附加选项</div>
          <div className="aidn-option-grid">
            {OPTION_ITEMS.map((item) => {
              const enabled = !item.modes || item.modes.includes(options.mode);
              return (
                <label
                  key={item.key}
                  className="aidn-check"
                  style={{ opacity: enabled ? 1 : 0.45 }}
                >
                  <input
                    type="checkbox"
                    disabled={!enabled}
                    checked={Boolean(options[item.key])}
                    onChange={() => toggle(item.key)}
                  />
                  {item.label}
                </label>
              );
            })}
          </div>

          <div className="aidn-integrity" data-state={report.complete ? 'ok' : 'warn'}>
            <span className="aidn-integrity__dot" aria-hidden="true" />
            <div className="aidn-integrity__body">
              <div className="aidn-integrity__title">
                {report.complete ? '记录完整' : '记录可能不完整'}
              </div>
              <div className="aidn-integrity__meta">
                {report.messageCount
                  ? `${report.messageCount} 条消息 · 用户 ${report.userCount} · AI ${report.assistantCount}`
                  : '尚未采集到聊天消息'}
                {report.complete && report.indexed ? ` · 最早 #${report.minIndex}` : ''}
              </div>
            </div>
            {!report.complete ? (
              <button type="button" className="aidn-btn" onClick={() => void store.completeHistory()}>
                向上加载
              </button>
            ) : null}
          </div>
          {report.complete && !report.indexed ? (
            <div className="aidn-hint" style={{ marginTop: 4 }}>
              页面未提供消息序号，完整性按是否已滚动到开头推断。
            </div>
          ) : null}
          {!report.complete ? (
            <div className="aidn-integrity-detail">
              <ul>
                {(report.reasons.length ? report.reasons : ['尚未采集到聊天消息。']).map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
              <div className="aidn-hint">也可手动滚动到对话顶部后再导出。</div>
              {options.mode !== 'summary' ? (
                <label className="aidn-check" style={{ marginTop: 6 }}>
                  <input type="checkbox" checked={acknowledged} onChange={() => setAcknowledged((v) => !v)} />
                  我已知晓，仍要导出
                </label>
              ) : null}
            </div>
          ) : null}

          <div className="aidn-section">文件名</div>
          <div className="aidn-preview">{filename}</div>
          <div className="aidn-preview-actions">
            <button type="button" className="aidn-btn" disabled={previewBusy} onClick={() => void togglePreview()}>
              {previewBusy ? '生成中…' : previewOpen ? '收起预览' : '预览'}
            </button>
            <button type="button" className="aidn-btn" disabled={previewBusy} onClick={() => void copyContent()}>
              复制内容
            </button>
            <button type="button" className="aidn-btn" onClick={() => void copyText(filename, '已复制文件名')}>
              复制文件名
            </button>
            <span className="aidn-hint" style={{ marginLeft: 'auto' }}>
              {previewText !== null ? `${previewText.length.toLocaleString()} 字符` : ''}
            </span>
          </div>
          {previewOpen && previewText !== null ? (
            <div className="aidn-preview-view" role="tablist" aria-label="预览视图">
              <button
                type="button"
                role="tab"
                aria-selected={previewView === 'raw'}
                data-active={previewView === 'raw'}
                className="aidn-preview-view__tab"
                onClick={() => setPreviewView('raw')}
              >
                原文
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={previewView === 'rendered'}
                data-active={previewView === 'rendered'}
                className="aidn-preview-view__tab"
                onClick={() => setPreviewView('rendered')}
              >
                渲染
              </button>
            </div>
          ) : null}
          {previewOpen && previewText !== null ? (
            previewView === 'rendered' ? (
              <div className="aidn-export-preview aidn-export-preview--rendered">
                <MarkdownView text={previewText.slice(0, PREVIEW_LIMIT)} />
              </div>
            ) : (
              <pre className="aidn-export-preview">{previewText.slice(0, PREVIEW_LIMIT)}</pre>
            )
          ) : null}
          {previewOpen && previewText !== null && previewText.length > PREVIEW_LIMIT ? (
            <div className="aidn-hint" style={{ marginTop: 4 }}>
              预览已截断，复制仍为完整内容
            </div>
          ) : null}
          <div className="aidn-hint" style={{ marginTop: 6 }}>
            {intent === 'attach'
              ? isCrossTarget
                ? `将在新标签页打开 ${targetName}，不会自动发送。`
                : '作为附件放入输入框，不会自动发送。'
              : 'Markdown · UTF-8 · 仅在本机生成'}
          </div>

          {!state.annotations.length ? (
            <div className="aidn-inline-note" style={{ marginTop: 10 }}>
              {options.mode === 'summary'
                ? '仅摘要模式需要至少一条标注。'
                : options.mode === 'user'
                  ? '摘要部分为空，用户消息仍会导出。'
                  : '摘要部分为空，聊天记录仍会导出。'}
            </div>
          ) : null}
        </div>

        <div className="aidn-dialog__foot">
          <span className="aidn-hint">
            {options.mode === 'summary'
              ? '模式 A · 仅摘要'
              : options.mode === 'user'
                ? '模式 B · 摘要 + 用户消息'
                : '模式 C · 完整上下文'}
          </span>
          <span className="aidn-dialog__spacer" />
          <button
            type="button"
            className="aidn-btn"
            onClick={() => (intent === 'attach' ? store.closeNewChat() : store.closeExport())}
          >
            取消
          </button>
          <button type="button" className="aidn-btn aidn-btn--solid" disabled={blocked || busy} onClick={() => void run()}>
            {busy
              ? '正在准备…'
              : intent === 'attach'
                ? isCrossTarget
                  ? '在新标签页打开并挂载'
                  : '新开对话并挂载文件'
                : '生成并下载 .md'}
          </button>
        </div>
      </div>
    </div>
  );
}
