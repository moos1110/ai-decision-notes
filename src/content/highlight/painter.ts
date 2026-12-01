import type { PlatformAdapter } from '../../adapters/types';
import { anchorToRange, matchAnchor } from '../../core/anchor';
import { buildTextIndex } from '../../core/text';
import { HIGHLIGHT_NAMES, HIGHLIGHT_PAINT_ORDER } from '../../shared/constants';
import type { Annotation, Attitude, HighlightMode } from '../../shared/types';

/**
 * 用 CSS Custom Highlight API 在网页原文上绘制标记：
 * 不修改 DOM、不插入节点，因此不影响原生选择、复制与 React 渲染。
 */

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

interface HighlightCtor {
  new (...ranges: AbstractRange[]): unknown;
}

function getRegistry(): HighlightRegistryLike | null {
  const css = (globalThis as unknown as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  return css?.highlights ?? null;
}

function getHighlightCtor(): HighlightCtor | null {
  const ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return ctor ?? null;
}

const MAX_RANGES = 800;

export class HighlightPainter {
  private annotations: Annotation[] = [];
  private mode: HighlightMode = 'background';
  private signature = '';

  constructor(private adapter: PlatformAdapter) {}

  setAnnotations(list: Annotation[]): void {
    this.annotations = list;
  }

  setMode(mode: HighlightMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.signature = '';
    this.refresh(true);
  }

  dispose(): void {
    this.clear();
  }

  /** 切换对话/等待内容加载时清空，避免标记短暂落在旧内容上 */
  suspend(): void {
    this.clear();
    this.signature = '';
  }

  private clear(): void {
    const registry = getRegistry();
    if (!registry) return;
    for (const name of Object.values(HIGHLIGHT_NAMES)) registry.delete(name);
  }

  refresh(force = false, units = this.adapter.getMessageUnits()): void {
    const registry = getRegistry();
    const HighlightImpl = getHighlightCtor();
    if (!registry || !HighlightImpl) return;

    if (this.mode === 'off') {
      this.clear();
      this.signature = 'off';
      return;
    }

    const unitById = new Map(units.map((unit) => [unit.id, unit]));
    // 被标注单元的文本长度能感知流式结束/内容变化，比只比 updatedAt 更可靠
    const textSignature = this.annotations
      .map((item) => (unitById.get(item.messageId)?.contentElement.textContent ?? '').length)
      .join(',');
    const signature = [
      this.mode,
      units.length,
      units[0]?.id ?? '',
      units[units.length - 1]?.id ?? '',
      textSignature,
      this.annotations.map((item) => `${item.id}:${item.updatedAt}`).join(','),
    ].join('|');
    if (!force && signature === this.signature) return;
    this.signature = signature;

    const indexCache = new Map<string, ReturnType<typeof buildTextIndex>>();

    const rangesByAttitude: Record<Attitude, Range[]> = { accept: [], ok: [], discuss: [], reject: [] };
    let total = 0;

    const sorted = [...this.annotations].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const annotation of sorted) {
      if (total >= MAX_RANGES) break;
      const unit = unitById.get(annotation.messageId);
      if (!unit || !annotation.anchor) continue;

      let index = indexCache.get(unit.id);
      if (!index) {
        index = buildTextIndex(unit.contentElement);
        indexCache.set(unit.id, index);
      }

      const span = matchAnchor(index, annotation.anchor);
      if (!span) continue;
      const range = anchorToRange(index, span);
      if (!range) continue;

      rangesByAttitude[annotation.attitude].push(range);
      total += 1;
    }

    this.clear();
    for (const attitude of HIGHLIGHT_PAINT_ORDER) {
      const ranges = rangesByAttitude[attitude];
      if (!ranges.length) continue;
      registry.set(HIGHLIGHT_NAMES[attitude], new HighlightImpl(...ranges));
    }
  }
}
