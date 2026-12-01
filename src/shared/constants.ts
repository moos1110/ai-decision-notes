import type { Attitude, ExportOptions, HighlightMode, Settings, ThemePreference } from './types';

/** 态度固定顺序：筛选、统计、导出章节都以此为准 */
export const ATTITUDE_ORDER: Attitude[] = ['accept', 'ok', 'discuss', 'reject'];

export interface AttitudeMeta {
  key: Attitude;
  icon: string;
  label: string;
  /** 悬浮栏按钮文案（更短） */
  shortLabel: string;
  desc: string;
  /** 导出时的章节标题 */
  sectionTitle: string;
  color: string;
  colorDark: string;
}

export const ATTITUDES: Record<Attitude, AttitudeMeta> = {
  accept: {
    key: 'accept',
    icon: '✅',
    label: '认可',
    shortLabel: '认可',
    desc: '明确接受，可作为已确认的决策依据',
    sectionTitle: '已认可的内容',
    color: '#2f7d4f',
    colorDark: '#5cbd8a',
  },
  ok: {
    key: 'ok',
    icon: '◉',
    label: '还行',
    shortLabel: '还行',
    desc: '基本接受但未最终确认，允许继续优化',
    sectionTitle: '基本接受的内容',
    color: '#5d6b7d',
    colorDark: '#95a8bc',
  },
  discuss: {
    key: 'discuss',
    icon: '💬',
    label: '待讨论',
    shortLabel: '待讨论',
    desc: '值得继续研究，目前没有结论',
    sectionTitle: '尚待讨论的内容',
    color: '#97701f',
    colorDark: '#d3a955',
  },
  reject: {
    key: 'reject',
    icon: '❌',
    label: '不认可',
    shortLabel: '不认可',
    desc: '明确反对，除非有新理由否则不要重复推荐',
    sectionTitle: '明确不认可的内容',
    color: '#a8453b',
    colorDark: '#e08279',
  },
};

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  mode: 'full',
  includeNotes: true,
  includeMessageIndex: true,
  includeTime: true,
  includeUrl: true,
  includeRefined: true,
  includePrompt: true,
};

export const DEFAULT_SETTINGS: Settings = {
  promptTemplate: '',
  exportOptions: { ...DEFAULT_EXPORT_OPTIONS },
  panelWidth: 380,
  panelOpen: true,
  highlightMode: 'background',
  quoteHeight: null,
  theme: 'auto',
  squeezePage: true,
  squeezePageCustomized: false,
  rememberExportOptions: false,
  undoDelete: true,
  undoWindowMs: 10000,
  shortcutsEnabled: true,
  shortcutPreset: 'alt',
};

export const THEME_MODES: { key: ThemePreference; label: string; desc: string }[] = [
  { key: 'auto', label: '跟随网页', desc: '随当前网页深浅色自动切换' },
  { key: 'light', label: '浅色', desc: '始终使用浅色面板' },
  { key: 'dark', label: '深色', desc: '始终使用深色面板' },
];

export const QUOTE_HEIGHT_MIN = 80;
export const QUOTE_HEIGHT_MAX = 400;

/** 每种态度一个 CSS Custom Highlight 注册名 */
export const HIGHLIGHT_NAMES: Record<Attitude, string> = {
  accept: 'aidn-hl-accept',
  ok: 'aidn-hl-ok',
  discuss: 'aidn-hl-discuss',
  reject: 'aidn-hl-reject',
};

/** 重叠时后注册者覆盖先注册者：把「否定」放最后，语义更重的优先显示 */
export const HIGHLIGHT_PAINT_ORDER: Attitude[] = ['ok', 'discuss', 'accept', 'reject'];

export const HIGHLIGHT_MODES: { key: HighlightMode; label: string; desc: string }[] = [
  { key: 'background', label: '背景色', desc: '用淡色背景标出被摘要的原文' },
  { key: 'underline', label: '下划线', desc: '只用彩色下划线，不改变背景' },
  { key: 'off', label: '关闭', desc: '不在网页上显示任何标记' },
];

export const PANEL_WIDTH_MIN = 320;
export const PANEL_WIDTH_MAX = 720;
export const PAGE_SQUEEZE_MIN_VIEWPORT = 1080;

export const DB_NAME = 'ai-decision-notes';
export const DB_VERSION = 1;
