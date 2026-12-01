import { useRef, useState } from 'react';
import type { BackupFile, RestoreOptions, RestoreReport } from '../../storage/backup';
import { BACKUP_MAX_BYTES, parseBackup } from '../../storage/backup';
import { downloadTextFile, formatDateTime, pad2, sanitizeFilename } from '../../shared/utils';
import type { AppState, AppStore } from '../store';
import { useDialogFocus } from './useDialogFocus';

interface Props {
  state: AppState;
  store: AppStore;
}

type BackupMode = 'export' | 'import';

/** 导入时可勾选的 section：与备份文件里的 sections 一一对应 */
interface SectionSelection {
  conversations: boolean;
  annotations: boolean;
  messages: boolean;
  settings: boolean;
  chain: boolean;
}

const EMPTY_SELECTION: SectionSelection = {
  conversations: false,
  annotations: false,
  messages: false,
  settings: false,
  chain: false,
};

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

/** 文件名时间戳：YYYY-MM-DD_HHmm */
function fileStamp(ts: number): string {
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}_${pad2(date.getHours())}${pad2(date.getMinutes())}`;
}

/** 备份弹窗：当前站点 JSON 导出 / 导入，两段式切换 */
export function BackupDialog({ state, store }: Props) {
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<BackupMode>('export');

  // 导出：摘要必选，消息缓存默认不导出
  const [exportSections, setExportSections] = useState({
    conversations: true,
    messages: false,
    settings: true,
    chain: true,
  });
  const [exporting, setExporting] = useState(false);

  // 导入：文件信息、解析结果与恢复选项
  const [fileInfo, setFileInfo] = useState<{ name: string; size: number } | null>(null);
  const [draft, setDraft] = useState<BackupFile | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [selected, setSelected] = useState<SectionSelection>(EMPTY_SELECTION);
  const [strategy, setStrategy] = useState<RestoreOptions['strategy']>('merge');
  const [confirmed, setConfirmed] = useState(false);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<RestoreReport | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const totalAnnotations = state.data.rows.reduce((sum, row) => sum + row.annotationCount, 0);
  const totalMessages = state.data.rows.reduce((sum, row) => sum + row.messageCount, 0);
  const mismatch = draft !== null && draft.platform !== state.platform;

  const resetImport = () => {
    setDraft(null);
    setParseError(null);
    setSelected(EMPTY_SELECTION);
    setStrategy('merge');
    setConfirmed(false);
    setResult(null);
    setRestoreError(null);
  };

  const readFile = async (file: File) => {
    setFileInfo({ name: file.name, size: file.size });
    resetImport();
    if (file.size > BACKUP_MAX_BYTES) {
      setParseError('备份文件超过 20MB，无法导入');
      return;
    }
    try {
      const text = await file.text();
      const backup = parseBackup(text);
      setDraft(backup);
      setSelected({
        conversations: Boolean(backup.sections.conversations),
        annotations: Boolean(backup.sections.annotations),
        messages: Boolean(backup.sections.messages),
        settings: backup.sections.settings !== undefined,
        chain: backup.sections.chain !== undefined,
      });
    } catch (error) {
      setParseError((error as Error).message || '读取备份文件失败');
    }
  };

  const runExport = async () => {
    setExporting(true);
    try {
      const backup = await store.createBackup({
        includeConversations: exportSections.conversations,
        includeAnnotations: true,
        includeMessages: exportSections.messages,
        includeSettings: exportSections.settings,
        includeChain: exportSections.chain,
      });
      const filename = `${sanitizeFilename(state.platformName)}_决策摘要备份_${fileStamp(Date.now())}.json`;
      downloadTextFile(filename, JSON.stringify(backup, null, 2), 'application/json;charset=utf-8');
      store.notify('已导出备份');
    } finally {
      setExporting(false);
    }
  };

  const selectedCount = Object.values(selected).filter(Boolean).length;
  const canImport =
    draft !== null &&
    !mismatch &&
    selectedCount > 0 &&
    (strategy !== 'overwrite' || confirmed) &&
    !importing &&
    result === null;

  const runImport = async () => {
    if (!draft) return;
    setImporting(true);
    setRestoreError(null);
    try {
      const report = await store.restoreFromBackup(draft, { strategy, sections: selected });
      setResult(report);
    } catch (error) {
      setRestoreError((error as Error).message || '导入备份失败');
    } finally {
      setImporting(false);
    }
  };

  const finish = () => store.closeBackup();

  const sectionRows: { key: keyof SectionSelection; label: string; text: string; exists: boolean }[] = draft
    ? [
        {
          key: 'conversations',
          label: '会话记录',
          text: `${draft.counts.conversations} 个会话`,
          exists: Boolean(draft.sections.conversations),
        },
        {
          key: 'annotations',
          label: '摘要与态度',
          text: `${draft.counts.annotations} 条摘要`,
          exists: Boolean(draft.sections.annotations),
        },
        {
          key: 'messages',
          label: '消息缓存',
          text: `${draft.counts.messages} 条缓存消息`,
          exists: Boolean(draft.sections.messages),
        },
        {
          key: 'settings',
          label: '站点设置',
          text: draft.sections.settings !== undefined ? '包含设置' : '无',
          exists: draft.sections.settings !== undefined,
        },
        {
          key: 'chain',
          label: '接续链',
          text: `${draft.counts.chainNodes} 个节点`,
          exists: draft.sections.chain !== undefined,
        },
      ]
    : [];

  return (
    <div
      className="aidn-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) store.closeBackup();
      }}
    >
      <div
        className="aidn-dialog aidn-dialog--backup"
        role="dialog"
        aria-modal="true"
        aria-label="备份与恢复"
        ref={dialogRef}
        tabIndex={-1}
      >
        <div className="aidn-dialog__head">
          <div>
            <div className="aidn-dialog__title">备份与恢复</div>
            <div className="aidn-hint">当前站点：{state.platformName} · JSON 文件</div>
          </div>
          <button type="button" className="aidn-icon-btn aidn-dialog__close" onClick={() => store.closeBackup()} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="aidn-dialog__body">
          <div className="aidn-mode-switch aidn-mode-switch--two" role="radiogroup" aria-label="备份模式">
            <label className="aidn-mode" data-active={mode === 'export'}>
              <input
                type="radio"
                name="aidn-backup-mode"
                checked={mode === 'export'}
                onChange={() => setMode('export')}
              />
              <span className="aidn-mode__title">导出备份</span>
            </label>
            <label className="aidn-mode" data-active={mode === 'import'}>
              <input
                type="radio"
                name="aidn-backup-mode"
                checked={mode === 'import'}
                onChange={() => setMode('import')}
              />
              <span className="aidn-mode__title">导入备份</span>
            </label>
          </div>

          {mode === 'export' ? (
            <>
              <div className="aidn-section">包含内容</div>
              <label className="aidn-check">
                <input type="checkbox" checked disabled />
                摘要与态度（必选）
              </label>
              <label className="aidn-check">
                <input
                  type="checkbox"
                  checked={exportSections.conversations}
                  onChange={() => setExportSections((prev) => ({ ...prev, conversations: !prev.conversations }))}
                />
                会话记录
              </label>
              <label className="aidn-check">
                <input
                  type="checkbox"
                  checked={exportSections.messages}
                  onChange={() => setExportSections((prev) => ({ ...prev, messages: !prev.messages }))}
                />
                消息缓存
              </label>
              <label className="aidn-check">
                <input
                  type="checkbox"
                  checked={exportSections.settings}
                  onChange={() => setExportSections((prev) => ({ ...prev, settings: !prev.settings }))}
                />
                站点设置
              </label>
              <label className="aidn-check">
                <input
                  type="checkbox"
                  checked={exportSections.chain}
                  onChange={() => setExportSections((prev) => ({ ...prev, chain: !prev.chain }))}
                />
                接续链
              </label>
              <div className="aidn-hint">
                消息缓存体积较大，默认不导出；不含消息时恢复后只保留摘要与元信息。
              </div>

              <div className="aidn-section">预计内容</div>
              <div className="aidn-hint">
                当前站点共 {state.data.rows.length} 个会话 · {totalAnnotations} 条摘要 · {totalMessages} 条缓存消息
              </div>
            </>
          ) : (
            <>
              <div className="aidn-section">选择文件</div>
              <div
                className="aidn-dropzone"
                data-active={dragging}
                role="button"
                tabIndex={0}
                onClick={() => inputRef.current?.click()}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  inputRef.current?.click();
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  const file = event.dataTransfer.files[0];
                  if (file) void readFile(file);
                }}
              >
                <div>拖入 JSON 备份，或点击选择</div>
                <div className="aidn-hint">仅支持本扩展导出的当前站点备份文件</div>
              </div>
              <input
                ref={inputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void readFile(file);
                  event.target.value = '';
                }}
              />

              {fileInfo ? (
                <div className="aidn-backup-file">
                  <span className="aidn-backup-file__name" title={fileInfo.name}>
                    {fileInfo.name}
                  </span>
                  <span className="aidn-backup-file__size">{formatBytes(fileInfo.size)}</span>
                </div>
              ) : null}

              {parseError ? <div className="aidn-warning">{parseError}</div> : null}

              {draft ? (
                <>
                  <div className="aidn-section">备份内容</div>
                  <div className="aidn-hint" style={{ marginBottom: 6 }}>
                    平台：{draft.platformName} · 导出时间：{formatDateTime(draft.exportedAt)}
                  </div>
                  <div className="aidn-backup-summary">
                    <div>
                      <span className="aidn-backup-summary__num">{draft.counts.conversations}</span>
                      <span>会话</span>
                    </div>
                    <div>
                      <span className="aidn-backup-summary__num">{draft.counts.annotations}</span>
                      <span>摘要</span>
                    </div>
                    <div>
                      <span className="aidn-backup-summary__num">{draft.counts.messages}</span>
                      <span>缓存消息</span>
                    </div>
                    <div>
                      <span className="aidn-backup-summary__num">{draft.counts.chainNodes}</span>
                      <span>接续节点</span>
                    </div>
                  </div>

                  {mismatch ? (
                    <div className="aidn-warning">
                      该备份属于 {draft.platformName}，请在对应站点导入
                    </div>
                  ) : null}

                  <div className="aidn-section">恢复内容</div>
                  {sectionRows.map((row) => (
                    <label
                      key={row.key}
                      className="aidn-check"
                      style={{ opacity: row.exists ? 1 : 0.45 }}
                    >
                      <input
                        type="checkbox"
                        disabled={!row.exists}
                        checked={row.exists && selected[row.key]}
                        onChange={() => setSelected((prev) => ({ ...prev, [row.key]: !prev[row.key] }))}
                      />
                      {row.label}
                      <span className="aidn-hint" style={{ marginLeft: 'auto' }}>
                        {row.text}
                      </span>
                    </label>
                  ))}

                  <div className="aidn-section">恢复策略</div>
                  <label
                    className="aidn-choice"
                    data-compact="true"
                    data-active={strategy === 'merge'}
                  >
                    <input
                      type="radio"
                      name="aidn-restore-strategy"
                      checked={strategy === 'merge'}
                      onChange={() => setStrategy('merge')}
                    />
                    <div className="aidn-choice__body">
                      <div className="aidn-choice__title">合并（跳过已存在）</div>
                      <div className="aidn-choice__desc">只补充缺失的会话、摘要、消息与接续节点，不覆盖本机记录。</div>
                    </div>
                  </label>
                  <label
                    className="aidn-choice"
                    data-compact="true"
                    data-active={strategy === 'overwrite'}
                  >
                    <input
                      type="radio"
                      name="aidn-restore-strategy"
                      checked={strategy === 'overwrite'}
                      onChange={() => setStrategy('overwrite')}
                    />
                    <div className="aidn-choice__body">
                      <div className="aidn-choice__title">覆盖（先清空当前站点数据）</div>
                      <div className="aidn-choice__desc">先清空当前站点的会话、摘要与消息，再写入备份内容。</div>
                    </div>
                  </label>

                  {strategy === 'overwrite' ? (
                    <>
                      <div className="aidn-warning">
                        覆盖会先删除当前站点的会话、摘要与消息，其他 AI 站点的数据不受影响。
                      </div>
                      <label className="aidn-check">
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={() => setConfirmed((value) => !value)}
                        />
                        我已知晓：将先清空当前站点的会话、摘要与消息
                      </label>
                    </>
                  ) : null}

                  {result ? (
                    <div className="aidn-backup-success">
                      <div>
                        已恢复：会话 {result.conversations} · 摘要 {result.annotations} · 消息 {result.messages} · 接续节点{' '}
                        {result.chainNodes}
                      </div>
                      {result.skipped > 0 ? <div>跳过已存在记录 {result.skipped} 条</div> : null}
                      {result.settingsNeedReload ? <div>设置已写入，刷新页面后完全生效</div> : null}
                    </div>
                  ) : null}

                  {restoreError ? <div className="aidn-warning">{restoreError}</div> : null}
                </>
              ) : null}
            </>
          )}
        </div>

        <div className="aidn-dialog__foot">
          <span className="aidn-hint">仅当前站点；接续链按平台合并</span>
          <span className="aidn-dialog__spacer" />
          {mode === 'export' ? (
            <button
              type="button"
              className="aidn-btn aidn-btn--solid"
              disabled={exporting}
              onClick={() => void runExport()}
            >
              {exporting ? '正在导出…' : '导出 JSON'}
            </button>
          ) : result ? (
            <button type="button" className="aidn-btn aidn-btn--solid" onClick={finish}>
              完成
            </button>
          ) : (
            <button
              type="button"
              className="aidn-btn aidn-btn--solid"
              disabled={!canImport}
              onClick={() => void runImport()}
            >
              {importing ? '正在导入…' : '导入备份'}
            </button>
          )}
          <button type="button" className="aidn-btn" onClick={() => store.closeBackup()}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
