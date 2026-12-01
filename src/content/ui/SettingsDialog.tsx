import { useRef, useState, type KeyboardEvent } from 'react';
import {
  ATTITUDE_ORDER,
  ATTITUDES,
  HIGHLIGHT_MODES,
  QUOTE_HEIGHT_MAX,
  QUOTE_HEIGHT_MIN,
  THEME_MODES,
} from '../../shared/constants';
import { DEFAULT_PROMPT_TEMPLATE } from '../../shared/prompt';
import type { AppState, AppStore } from '../store';
import { useDialogFocus } from './useDialogFocus';

interface Props {
  state: AppState;
  store: AppStore;
}

const SETTINGS_TABS = [
  { key: 'appearance', label: '外观' },
  { key: 'panel', label: '面板' },
  { key: 'export', label: '导出' },
  { key: 'data', label: '数据' },
  { key: 'about', label: '关于' },
] as const;

type SettingsTab = (typeof SETTINGS_TABS)[number]['key'];

/** 直接读扩展清单，避免版本号在 UI 里写死后与 manifest 不一致 */
const EXT_VERSION = (() => {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return '1.1.3';
  }
})();

export function SettingsDialog({ state, store }: Props) {
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const [tab, setTab] = useState<SettingsTab>('appearance');
  const [template, setTemplate] = useState(state.settings.promptTemplate || DEFAULT_PROMPT_TEMPLATE);
  const [confirmClear, setConfirmClear] = useState<'none' | 'conversation' | 'all'>('none');
  const [saving, setSaving] = useState(false);

  const dirty = template.trim() !== (state.settings.promptTemplate || '').trim();

  const save = async () => {
    setSaving(true);
    try {
      await store.savePromptTemplate(template);
    } finally {
      setSaving(false);
    }
  };

  /** 标签条支持左右方向键切换，焦点跟随到新标签 */
  const onTabsKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const index = SETTINGS_TABS.findIndex((item) => item.key === tab);
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = SETTINGS_TABS[(index + step + SETTINGS_TABS.length) % SETTINGS_TABS.length];
    setTab(next.key);
    tabsRef.current?.querySelector<HTMLElement>(`[data-tab="${next.key}"]`)?.focus();
  };

  return (
    <div className="aidn-overlay" onMouseDown={(event) => event.target === event.currentTarget && store.toggleSettings()}>
      <div
        className="aidn-dialog aidn-dialog--settings"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        ref={dialogRef}
        tabIndex={-1}
      >
        <div className="aidn-dialog__head">
          <div>
            <div className="aidn-dialog__title">设置</div>
            <div className="aidn-hint">本机保存，不会上传。</div>
          </div>
          <button type="button" className="aidn-icon-btn aidn-dialog__close" onClick={() => store.toggleSettings()} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="aidn-dialog__body aidn-dialog__body--flush">
          <div className="aidn-settings-tabs" role="tablist" aria-label="设置分区" ref={tabsRef} onKeyDown={onTabsKeyDown}>
            {SETTINGS_TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                id={`aidn-settings-tab-${item.key}`}
                data-tab={item.key}
                aria-selected={tab === item.key}
                tabIndex={tab === item.key ? 0 : -1}
                className="aidn-settings-tab"
                data-active={tab === item.key}
                onClick={() => setTab(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="aidn-settings-panel" role="tabpanel" aria-labelledby={`aidn-settings-tab-${tab}`}>
            {tab === 'appearance' ? (
              <>
                <div className="aidn-section">主题</div>
                <div className="aidn-hint" style={{ marginBottom: 6 }}>
                  默认跟随网页；也可手动固定。
                </div>
                {THEME_MODES.map((mode) => (
                  <label
                    key={mode.key}
                    className="aidn-choice"
                    data-compact="true"
                    data-active={state.settings.theme === mode.key}
                  >
                    <input
                      type="radio"
                      name="aidn-theme"
                      checked={state.settings.theme === mode.key}
                      onChange={() => store.setThemePreference(mode.key)}
                    />
                    <div className="aidn-choice__body">
                      <div className="aidn-choice__title">{mode.label}</div>
                      <div className="aidn-choice__desc">{mode.desc}</div>
                    </div>
                  </label>
                ))}

                <div className="aidn-section">网页原文标记</div>
                <div className="aidn-hint" style={{ marginBottom: 6 }}>
                  只改变网页上的颜色，不改原文。
                </div>
                {HIGHLIGHT_MODES.map((mode) => (
                  <label
                    key={mode.key}
                    className="aidn-choice"
                    data-compact="true"
                    data-active={state.settings.highlightMode === mode.key}
                  >
                    <input
                      type="radio"
                      name="aidn-highlight-mode"
                      checked={state.settings.highlightMode === mode.key}
                      onChange={() => store.setHighlightMode(mode.key)}
                    />
                    <div className="aidn-choice__body">
                      <div className="aidn-choice__title">{mode.label}</div>
                      <div className="aidn-choice__desc">{mode.desc}</div>
                    </div>
                  </label>
                ))}
                <div className="aidn-hl-legend" aria-hidden="true">
                  {ATTITUDE_ORDER.map((key) => (
                    <span key={key} className="aidn-hl-chip" data-attitude={key}>
                      <i className="aidn-hl-swatch" />
                      {ATTITUDES[key].label}
                    </span>
                  ))}
                </div>
                <div className="aidn-hint" style={{ marginTop: 4 }}>
                  两种标记互斥，不会同时出现。
                </div>
              </>
            ) : null}

            {tab === 'panel' ? (
              <>
                <div className="aidn-section">面板布局</div>
                <label className="aidn-check">
                  <input
                    type="checkbox"
                    checked={state.settings.squeezePage}
                    onChange={(event) => store.setSqueezePage(event.target.checked)}
                  />
                  分栏显示
                </label>
                <div className="aidn-hint" style={{ marginTop: 2 }}>
                  面板打开时把正文向左收；窗口窄于 1080px 时自动覆盖。
                </div>

                <div className="aidn-section">摘要片段高度</div>
                <label className="aidn-check">
                  <input
                    type="radio"
                    name="aidn-quote-height"
                    checked={state.settings.quoteHeight === null}
                    onChange={() => store.setQuoteHeight(null)}
                  />
                  自动高度
                </label>
                <label className="aidn-check">
                  <input
                    type="radio"
                    name="aidn-quote-height"
                    checked={state.settings.quoteHeight !== null}
                    onChange={() => store.setQuoteHeight(state.settings.quoteHeight ?? 160)}
                  />
                  固定高度（超出后片段内滚动）
                </label>
                {state.settings.quoteHeight !== null ? (
                  <div className="aidn-row">
                    <input
                      className="aidn-range"
                      type="range"
                      min={QUOTE_HEIGHT_MIN}
                      max={QUOTE_HEIGHT_MAX}
                      step={20}
                      value={state.settings.quoteHeight}
                      onChange={(event) => store.setQuoteHeight(Number(event.target.value))}
                      aria-label="摘要片段固定高度"
                    />
                    <span className="aidn-hint" style={{ minWidth: 44 }}>
                      {state.settings.quoteHeight}px
                    </span>
                  </div>
                ) : null}
                <div className="aidn-hint" style={{ marginTop: 2 }}>
                  宽表格可在片段内横向滚动。
                </div>

                <div className="aidn-section">快捷键</div>
                <label className="aidn-check">
                  <input
                    type="checkbox"
                    checked={state.settings.shortcutsEnabled}
                    onChange={(event) => store.setShortcutsEnabled(event.target.checked)}
                  />
                  启用标记快捷键
                </label>
                <label
                  className="aidn-choice"
                  data-compact="true"
                  data-active={state.settings.shortcutsEnabled && state.settings.shortcutPreset === 'alt'}
                  data-disabled={!state.settings.shortcutsEnabled}
                >
                  <input
                    type="radio"
                    name="aidn-shortcut-preset"
                    checked={state.settings.shortcutPreset === 'alt'}
                    disabled={!state.settings.shortcutsEnabled}
                    onChange={() => store.setShortcutPreset('alt')}
                  />
                  <div className="aidn-choice__body">
                    <div className="aidn-choice__title">Alt + 1~4</div>
                    <div className="aidn-choice__desc">按住 Alt 再按数字键标记态度。</div>
                  </div>
                </label>
                <label
                  className="aidn-choice"
                  data-compact="true"
                  data-active={state.settings.shortcutsEnabled && state.settings.shortcutPreset === 'ctrl-alt'}
                  data-disabled={!state.settings.shortcutsEnabled}
                >
                  <input
                    type="radio"
                    name="aidn-shortcut-preset"
                    checked={state.settings.shortcutPreset === 'ctrl-alt'}
                    disabled={!state.settings.shortcutsEnabled}
                    onChange={() => store.setShortcutPreset('ctrl-alt')}
                  />
                  <div className="aidn-choice__body">
                    <div className="aidn-choice__title">Ctrl + Alt + 1~4</div>
                    <div className="aidn-choice__desc">避免与浏览器或输入法快捷键冲突时使用。</div>
                  </div>
                </label>
                <div className="aidn-hint" style={{ marginTop: 2 }}>
                  选中文字后按数字直接标记态度；/ 聚焦面板搜索。输入框内或弹窗打开时不生效。
                </div>
              </>
            ) : null}

            {tab === 'export' ? (
              <>
                <div className="aidn-section">默认导出方式</div>
                <div className="aidn-hint" style={{ marginBottom: 6 }}>
                  决定打开导出弹窗时如何初始化。
                </div>
                <label
                  className="aidn-choice"
                  data-compact="true"
                  data-active={!state.settings.rememberExportOptions}
                >
                  <input
                    type="radio"
                    name="aidn-export-default"
                    checked={!state.settings.rememberExportOptions}
                    onChange={() => store.setRememberExportOptions(false)}
                  />
                  <div className="aidn-choice__body">
                    <div className="aidn-choice__title">每次使用默认值</div>
                    <div className="aidn-choice__desc">固定选中完整聊天记录，附加内容全部勾选。</div>
                  </div>
                </label>
                <label
                  className="aidn-choice"
                  data-compact="true"
                  data-active={state.settings.rememberExportOptions}
                >
                  <input
                    type="radio"
                    name="aidn-export-default"
                    checked={state.settings.rememberExportOptions}
                    onChange={() => store.setRememberExportOptions(true)}
                  />
                  <div className="aidn-choice__body">
                    <div className="aidn-choice__title">记住上一次选择</div>
                    <div className="aidn-choice__desc">沿用上次导出的模式与全部勾选项。</div>
                  </div>
                </label>

                <div className="aidn-section">上下文接续提示词</div>
                <div className="aidn-hint" style={{ marginBottom: 6 }}>
                  仅用于「摘要 + 用户消息」和「完整聊天记录」。
                </div>
                <textarea
                  className="aidn-textarea"
                  value={template}
                  onChange={(event) => setTemplate(event.target.value)}
                  spellCheck={false}
                />
                <div className="aidn-row">
                  <button type="button" className="aidn-btn aidn-btn--solid" onClick={() => void save()} disabled={!dirty || saving}>
                    {saving ? '保存中…' : '保存模板'}
                  </button>
                  <button type="button" className="aidn-btn" onClick={() => setTemplate(DEFAULT_PROMPT_TEMPLATE)}>
                    恢复默认
                  </button>
                  <span className="aidn-hint">{dirty ? '有未保存的修改' : '与当前设置一致'}</span>
                </div>
              </>
            ) : null}

            {tab === 'data' ? (
              <>
                <div className="aidn-section">当前对话</div>
                <div className="aidn-hint">
                  {state.annotations.length} 条标注 · {state.messages.length} 条缓存消息
                </div>
                <div className="aidn-row">
                  <button type="button" className="aidn-btn aidn-btn--solid" onClick={() => store.openData()}>
                    管理会话数据
                  </button>
                </div>
                <div className="aidn-row">
                  {confirmClear === 'conversation' ? (
                    <>
                      <button type="button" className="aidn-btn aidn-btn--danger" onClick={() => void store.clearConversation().then(() => setConfirmClear('none'))}>
                        确认清除当前对话
                      </button>
                      <button type="button" className="aidn-btn" onClick={() => setConfirmClear('none')}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button type="button" className="aidn-btn" onClick={() => setConfirmClear('conversation')}>
                      清除当前对话的标注与缓存
                    </button>
                  )}
                </div>

                <div className="aidn-section">删除保护</div>
                <label className="aidn-check">
                  <input
                    type="checkbox"
                    checked={state.settings.undoDelete}
                    onChange={(event) => store.setUndoDelete(event.target.checked)}
                  />
                  允许撤销删除
                </label>
                <div className="aidn-row">
                  <span className="aidn-hint">撤销窗口</span>
                  <select
                    className="aidn-select"
                    value={state.settings.undoWindowMs}
                    disabled={!state.settings.undoDelete}
                    onChange={(event) => store.setUndoWindow(Number(event.target.value))}
                    aria-label="撤销窗口"
                  >
                    <option value={5000}>5 秒</option>
                    <option value={10000}>10 秒</option>
                    <option value={30000}>30 秒</option>
                  </select>
                </div>
                <div className="aidn-hint" style={{ marginTop: 2 }}>
                  撤销仅在当前页面有效；刷新或切换会话后失效。关闭后删除仍需二次确认。
                </div>

                <div className="aidn-section">备份与恢复</div>
                <div className="aidn-hint">导出当前站点数据与接续链，或从 JSON 恢复。</div>
                <div className="aidn-row">
                  <button type="button" className="aidn-btn" onClick={() => store.openBackup()}>
                    打开备份与恢复
                  </button>
                </div>

                <div className="aidn-danger-zone">
                  <div className="aidn-section" style={{ marginTop: 0 }}>
                    全部数据
                  </div>
                  <div className="aidn-hint">清除当前站点的全部摘要与缓存，设置保留；不可撤销。</div>
                  <div className="aidn-row">
                    {confirmClear === 'all' ? (
                      <>
                        <button type="button" className="aidn-btn aidn-btn--danger" onClick={() => void store.clearAll().then(() => setConfirmClear('none'))}>
                          确认清除全部数据
                        </button>
                        <button type="button" className="aidn-btn" onClick={() => setConfirmClear('none')}>
                          取消
                        </button>
                      </>
                    ) : (
                      <button type="button" className="aidn-btn" onClick={() => setConfirmClear('all')}>
                        清除全部本地数据
                      </button>
                    )}
                  </div>
                </div>
              </>
            ) : null}

            {tab === 'about' ? (
              <>
                <div className="aidn-section">使用方式</div>
                <ol className="aidn-about-list">
                  <li>划词后选择 ✅ / ◉ / 💬 / ❌ 记录态度</li>
                  <li>卡片可改态度、备注、整理后表述</li>
                  <li>导出 .md，或直接挂载到新对话</li>
                </ol>

                <div className="aidn-section">隐私</div>
                <div className="aidn-hint">
                  全部数据只存在本机；不读取密码、Cookie 或 Token，也不请求第三方接口。
                </div>
                <div className="aidn-hint" style={{ marginTop: 14 }}>
                  版本 {EXT_VERSION} · Manifest V3 · Chrome / Edge
                </div>
              </>
            ) : null}
          </div>
        </div>

        <div className="aidn-dialog__foot">
          <span className="aidn-dialog__spacer" />
          <button type="button" className="aidn-btn" onClick={() => store.toggleSettings()}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
