import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GeminiAdapter, GEMINI_ATTACH_TIMING } from '../src/adapters/gemini';
import { harvest, resetHarvestCache } from '../src/core/collector';
import { buildMarkdownFile } from '../src/core/new-chat';
import { loadFixture } from './helpers/fixture';

class FakeDataTransfer {
  file: File | null = null;
  effectAllowed = 'all';
  dropEffect = 'none';
  items = {
    add: (file: File) => {
      this.file = file;
    },
  };
  get files(): File[] {
    return this.file ? [this.file] : [];
  }
  get types(): string[] {
    return this.file ? ['Files'] : [];
  }
}

class FakeDragEvent extends Event {
  dataTransfer: FakeDataTransfer | null;
  clientX: number;
  clientY: number;
  constructor(type: string, init: DragEventInit = {}) {
    super(type, init);
    this.dataTransfer = (init.dataTransfer as unknown as FakeDataTransfer) ?? null;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
  }
}

const BASE_TIMING = { ...GEMINI_ATTACH_TIMING };

afterEach(() => {
  Object.assign(GEMINI_ATTACH_TIMING, BASE_TIMING);
});

describe('Gemini 适配层', () => {
  let adapter: GeminiAdapter;

  beforeEach(() => {
    loadFixture('gemini-sample.html', '/app/8f6f861e7a50cd46');
    resetHarvestCache();
    adapter = new GeminiAdapter();
    Object.defineProperty(globalThis, 'DataTransfer', { configurable: true, value: FakeDataTransfer });
    Object.defineProperty(globalThis, 'DragEvent', { configurable: true, value: FakeDragEvent });
  });

  it('识别两轮问答，index 与稳定 ID 正确', () => {
    const units = adapter.getMessageUnits();
    expect(units.map((unit) => [unit.role, unit.index, unit.id])).toEqual([
      ['user', 0, 'u_8f6f861e7a50cd46'],
      ['assistant', 1, 'r_c2489267f2f4923b'],
      ['user', 2, 'u_882e02e25de50d8b'],
      ['assistant', 3, 'r_882e02e25de50d8b'],
    ]);
    expect(adapter.supportsMessageIndex()).toBe(true);
    expect(adapter.getConversationId()).toBe('8f6f861e7a50cd46');
    expect(adapter.getConversationTitle()).toBe('功能介绍与服务指引');
  });

  it('代码块语言、表格、图片卡与隐藏重复文本处理正确', () => {
    const units = adapter.getMessageUnits();
    const messages = harvest(adapter, units).messages;
    const user = messages[0];
    const ai = messages[1];

    expect(user.markdown).toContain('告诉我你可以干什么？');
    expect(user.markdown).not.toContain('你说');

    expect(ai.markdown).toContain('我可以帮你处理很多事情。');
    expect(ai.markdown).toContain('```python\nprint("hi")\n```');
    expect(ai.markdown).toContain('| A | B |');
    expect(ai.markdown).toContain('![示意图](https://cdn.example.com/gemini.png)');
    expect(ai.markdown).toContain('图 1 示意图');
    expect(ai.markdown).not.toContain('复制');
    expect(ai.markdown).not.toContain('更多选项');
  });

  it('composer 无 form、无 file input，drop 目标是内层文件选择器', () => {
    const ref = adapter.getActiveComposer();
    expect(ref).toBeTruthy();
    expect(ref!.editor.getAttribute('contenteditable')).toBe('true');
    expect(ref!.form.tagName.toLowerCase()).toBe('input-area-v2');
    expect(ref!.draft).toBe(false);
    expect(adapter.getUploadInput()).toBeNull();

    const target = adapter.getUploadDropTarget(ref!);
    expect(target).toBe(document.querySelector('.text-input-field[xapfileselectordropzone]'));
    // 内层在宿主内部，事件靠冒泡到达宿主
    expect(document.querySelector('.xap-uploader-dropzone')!.contains(target!)).toBe(true);
  });

  it('内层属性缺失时仍回退 .text-input-field，全部不可用返回 null', () => {
    const ref = adapter.getActiveComposer()!;
    const field = document.querySelector('.text-input-field')!;
    field.removeAttribute('xapfileselectordropzone');
    expect(adapter.getUploadDropTarget(ref)).toBe(field);

    field.remove();
    document.querySelector('.xap-uploader-dropzone')!.setAttribute('file-drop-zone', 'false');
    expect(adapter.getUploadDropTarget(ref)).toBeNull();
  });

  it('尝试 1：空 type、跨帧、drop 后不立刻 dragend', async () => {
    const ref = adapter.getActiveComposer()!;
    const target = adapter.getUploadDropTarget(ref)!;
    const file = new File(['# test'], '上下文.md', { type: 'text/markdown' });
    const seenTypes: string[] = [];
    const dragEnds: number[] = [];
    let dropTarget: EventTarget | null = null;
    let filesAtDrop = -1;

    target.addEventListener('dragover', (event) => event.preventDefault());
    target.addEventListener('drop', (event) => {
      const dt = (event as FakeDragEvent).dataTransfer;
      const dropped = dt?.file;
      dropTarget = event.target;
      filesAtDrop = dt?.files.length ?? -1;
      if (!dropped) return;
      seenTypes.push(dropped.type);
      const chip = document.createElement('div');
      chip.className = 'uploader-file-preview-container';
      chip.textContent = dropped.name;
      ref.form.appendChild(chip);
    });
    target.addEventListener('dragend', () => dragEnds.push(performance.now()));

    const outcome = await adapter.attachFile(ref, file, {
      countChips: () => adapter.countAttachmentChips(ref),
      hasFilename: (name) => ref.form.textContent!.includes(name),
    });
    expect(outcome).toBe('ok');
    expect(adapter.countAttachmentChips(ref)).toBe(1);
    expect(seenTypes).toEqual(['']);
    expect(dropTarget).toBe(target);
    expect(filesAtDrop).toBe(1);
    // 1.1.2 的回归点：drop 后不能立刻 dragend，否则站点会当成取消上传
    expect(dragEnds).toHaveLength(0);
  });

  it('尝试 1 无 ack 时不再深层拖拽，直接走附件上传', async () => {
    Object.assign(GEMINI_ATTACH_TIMING, { verify: 80, poll: 20 });
    const ref = adapter.getActiveComposer()!;
    const editor = ref.form.querySelector('.ql-editor')!;
    const file = new File(['# test'], '上下文.md', { type: 'text/markdown' });
    const editorDrops: Node[] = [];

    editor.addEventListener('drop', (event) => {
      editorDrops.push(event.target as Node);
    });

    const outcome = await adapter.attachFile(ref, file, {
      countChips: () => adapter.countAttachmentChips(ref),
      hasFilename: (name) => ref.form.textContent!.includes(name),
    });
    expect(outcome).toBe('unverified');
    expect(editorDrops).toHaveLength(0);
  });

  it('一次无 chip → unverified，只 drop 1 次', async () => {
    Object.assign(GEMINI_ATTACH_TIMING, { verify: 40, poll: 10 });
    const ref = adapter.getActiveComposer()!;
    const target = adapter.getUploadDropTarget(ref)!;
    const file = new File(['# test'], '上下文.md', { type: 'text/markdown' });
    const seen: string[] = [];

    target.addEventListener('dragover', (event) => event.preventDefault());
    target.addEventListener('drop', (event) => {
      const dropped = (event as FakeDragEvent).dataTransfer?.file;
      if (dropped) seen.push(dropped.type);
    });

    const outcome = await adapter.attachFile(ref, file, {
      countChips: () => adapter.countAttachmentChips(ref),
      hasFilename: () => false,
    });
    expect(outcome).toBe('unverified');
    expect(seen).toHaveLength(1);
    expect(seen.every((type) => type === '')).toBe(true);
  });

  it('拖拽一次失败后，直接打开上传菜单写 docs input 兜底', async () => {
    Object.assign(GEMINI_ATTACH_TIMING, { verify: 40, poll: 10 });
    const ref = adapter.getActiveComposer()!;
    const target = adapter.getUploadDropTarget(ref)!;
    const file = new File(['# test'], '上下文.md', { type: 'text/markdown' });
    const drops: string[] = [];

    target.addEventListener('dragover', (event) => event.preventDefault());
    target.addEventListener('drop', (event) => {
      const dropped = (event as FakeDragEvent).dataTransfer?.file;
      if (dropped) drops.push(dropped.type);
    });

    const button = document.createElement('button');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('jslog', '300142;track:generic_click');
    ref.form.appendChild(button);

    const overlay = document.createElement('div');
    overlay.className = 'cdk-overlay-container';
    document.body.appendChild(overlay);

    const menu = document.createElement('gem-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('data-visible', 'true');
    const hidden = document.createElement('div');
    hidden.className = 'hidden-uploader';
    const uploader = document.createElement('uploader');

    const image = document.createElement('input');
    image.type = 'file';
    image.className = 'hidden-file-input';
    image.multiple = true;
    image.setAttribute('accept', 'image/*,video/*');

    const docs = document.createElement('input');
    docs.type = 'file';
    docs.className = 'hidden-file-input';
    docs.multiple = true;
    docs.setAttribute('accept', '.txt,.md,.markdown,.pdf');
    let stored: FileList | null = null;
    Object.defineProperty(docs, 'files', {
      configurable: true,
      get: () => stored,
      set: (value: FileList) => {
        stored = value;
      },
    });
    docs.addEventListener('change', () => {
      const chip = document.createElement('div');
      chip.className = 'uploader-file-preview-container';
      chip.textContent = file.name;
      ref.form.appendChild(chip);
    });

    uploader.append(image, docs);
    hidden.appendChild(uploader);
    menu.appendChild(hidden);

    button.addEventListener('click', () => {
      if (!menu.isConnected) {
        overlay.appendChild(menu);
        button.setAttribute('aria-expanded', 'true');
      } else {
        menu.remove();
        button.setAttribute('aria-expanded', 'false');
      }
    });

    const outcome = await adapter.attachFile(ref, file, {
      countChips: () => adapter.countAttachmentChips(ref),
      hasFilename: (name) => ref.form.textContent!.includes(name),
    });

    expect(outcome).toBe('ok');
    expect(drops).toHaveLength(1);
    expect(docs.files?.length).toBe(1);
    expect(image.files?.length ?? 0).toBe(0);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(menu.isConnected).toBe(false);
    expect(adapter.countAttachmentChips(ref)).toBe(1);
  });

  it('全局 Markdown 文件类型保持不变', () => {
    expect(buildMarkdownFile('a.md', 'x').type).toBe('text/markdown;charset=utf-8');
  });

  it('忙闲判断与工作模式提示', () => {
    expect(adapter.isBusy()).toBe(false);
    document.querySelector('.response-footer')?.classList.remove('complete');
    expect(adapter.isBusy()).toBe(true);
    document.querySelector('#chat-history')?.remove();
    document.querySelector('infinite-scroller')?.remove();
    expect(adapter.getUnavailableReason()).toContain('未识别到 Gemini');
  });

  it('新对话页返回 pending ID、无消息、composer draft', () => {
    loadFixture('gemini-new.html', '/app');
    expect(adapter.isNewChatPage()).toBe(true);
    expect(adapter.getConversationId()).toMatch(/^pending-/);
    expect(adapter.getMessageUnits()).toHaveLength(0);
    expect(adapter.getActiveComposer()?.draft).toBe(true);
    expect(adapter.getNewChatControl()?.getAttribute('aria-label')).toBe('发起新对话');
  });
});
