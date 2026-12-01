import { createRoot } from 'react-dom/client';
import { getAdapter } from '../adapters';
import { squeezeTarget as resolveSqueezeTarget } from '../adapters/common';
import type { PlatformAdapter } from '../adapters/types';
import { peekPendingUpload, putPendingUpload } from '../core/new-chat';
import { inspectSelection } from '../core/selection';
import { loadEnabled } from '../storage/enabled';
import { loadAnnotations, loadMessages, loadSettings } from '../storage/repository';
import { waitForStable } from './activation';
import { AttachController } from './attach';
import { createUiHost } from './host';
import { AppStore } from './store';
import { App } from './ui/App';

declare global {
  interface Window {
    __aidnLoaded?: boolean;
  }
}

const HOST_SELECTOR = '#ai-decision-notes-root';

function isInsideUi(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(HOST_SELECTOR));
}

function attachSelectionListeners(store: AppStore): () => void {
  let pointerActive = false;
  /**
   * 指针正按在插件自己的 UI 上。部分站点（智谱清言）会在 pointerdown 时清掉
   * 原生选区，触发 selectionchange；若此时收起悬浮栏，按钮会在 click 之前被卸载，
   * 表现为「点了认可但什么也没发生」。这个标记让这类选区变化不收起工具栏。
   */
  let uiPointerActive = false;
  let uiPointerTimer = 0;

  const holdUiPointer = (ms: number) => {
    uiPointerActive = true;
    window.clearTimeout(uiPointerTimer);
    uiPointerTimer = window.setTimeout(() => {
      uiPointerActive = false;
    }, ms);
  };

  const onPointerDown = (event: PointerEvent) => {
    if (isInsideUi(event.target)) {
      holdUiPointer(1500);
      return;
    }
    // 点击页面其它位置时收起悬浮栏
    store.hideToolbar();
    pointerActive = true;
  };

  const onPointerUp = (event: PointerEvent) => {
    if (uiPointerActive) {
      // click 在 pointerup 之后派发；多留一段时间给站点延后的 selectionchange
      holdUiPointer(400);
      return;
    }
    if (!pointerActive) return;
    pointerActive = false;
    if (isInsideUi(event.target)) return;
    // 等浏览器完成选区更新后再读取
    requestAnimationFrame(() => store.refreshSelection());
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === 'Shift' || event.shiftKey || event.key === 'a' || event.key === 'A') {
      requestAnimationFrame(() => store.refreshSelection());
    }
  };

  const onSelectionChange = () => {
    if (uiPointerActive) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) store.hideToolbar();
  };

  const onScroll = () => store.hideToolbar();

  // 拉窗口后选区被重排，工具栏要重新贴住选区下方
  let resizeRaf = 0;
  const onResize = () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => store.repositionToolbar());
  };
  window.addEventListener('resize', onResize);

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('keyup', onKeyUp, true);
  document.addEventListener('selectionchange', onSelectionChange);
  document.addEventListener('scroll', onScroll, true);

  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('keyup', onKeyUp, true);
    document.removeEventListener('selectionchange', onSelectionChange);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onResize);
    cancelAnimationFrame(resizeRaf);
    window.clearTimeout(uiPointerTimer);
  };
}

/**
 * 只观察滚动容器的插删。
 * 不再监听 body 整棵子树的 class——站点 hover / 流式标记抖动会制造大量无谓采集。
 */
function watchDom(store: AppStore, adapter: PlatformAdapter): () => void {
  // 流式输出时 token 插入非常密集，先把连续变动合并成一次调度，避免反复清/建采集定时器
  let mutationSettleTimer = 0;
  const observer = new MutationObserver(() => {
    if (mutationSettleTimer) return;
    mutationSettleTimer = window.setTimeout(() => {
      mutationSettleTimer = 0;
      store.scheduleHarvest();
    }, 250);
  });
  let boundRoot: HTMLElement | null = null;

  const bind = () => {
    const root = adapter.getScrollContainer() ?? document.body;
    if (root === boundRoot) return;
    observer.disconnect();
    observer.observe(root, { childList: true, subtree: true });
    boundRoot = root;
  };
  bind();

  // 滚动容器被站点替换时重新绑定；后台标签页不做无意义的 DOM 查询
  const rebindTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') bind();
  }, 5000);
  // 流式期间只记标记；站点常靠移除 class 结束流式，这里靠轮询捕捉忙→闲
  const idleTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') store.pollBusy();
  }, 1000);

  const titleEl = document.querySelector('title');
  // 标题变化可能只改文本节点，仍由轻量轮询兜住忙闲切换
  const titleObserver = new MutationObserver(() => store.scheduleHarvest(400));
  if (titleEl) titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });

  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    // 后台期间滚动容器可能已被站点替换，回前台先重绑再补采
    bind();
    store.scheduleHarvest(200);
  };
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    observer.disconnect();
    window.clearTimeout(mutationSettleTimer);
    window.clearInterval(rebindTimer);
    window.clearInterval(idleTimer);
    titleObserver.disconnect();
    document.removeEventListener('visibilitychange', onVisible);
  };
}

/** 单页应用路由切换、会话切换检测 */
function watchRoute(adapter: PlatformAdapter, onNavigate: () => void): () => void {
  let lastHref = location.href;
  let lastConversationId = adapter.getConversationId();

  const check = () => {
    // 后台标签页不做路由检查；回前台后的补采会在 harvestNow 里校正会话 ID
    if (document.visibilityState === 'hidden') return;
    const href = location.href;
    const conversationId = adapter.getConversationId();
    if (href === lastHref && conversationId === lastConversationId) return;
    lastHref = href;
    lastConversationId = conversationId;
    onNavigate();
  };

  const timer = window.setInterval(check, 800);
  window.addEventListener('popstate', check);

  return () => {
    window.clearInterval(timer);
    window.removeEventListener('popstate', check);
  };
}

async function bootstrap(): Promise<void> {
  if (window.__aidnLoaded) return;
  const adapter = getAdapter(location.href);
  if (!adapter) return;
  // 全局开关关闭时直接退出：不建 UI、不挂监听、不采集、不写页面属性
  if (!(await loadEnabled())) return;
  window.__aidnLoaded = true;

  const settings = await loadSettings();

  let store: AppStore | null = null;
  let attachController: AttachController | null = null;
  const cleanups: Array<() => void> = [];
  let activating: Promise<void> | null = null;
  let navSeq = 0;
  let pendingRange: Range | null = null;
  let claimError: string | null = null;

  /**
   * 跨 AI 新建：目标页启动时向后台认领载荷，写入本页 sessionStorage。
   * 必须发生在 activate() 之前，现有「有 pending 就跳过 stability」的逻辑才能生效。
   */
  const claimCrossTabPayload = async (): Promise<void> => {
    try {
      const response = (await chrome.runtime.sendMessage({ type: 'aidn:xfer:claim' })) as
        | {
            ok?: boolean;
            reason?: string;
            payload?: { filename: string; content: string; createdAt?: number; lineageId?: string };
          }
        | undefined;
      if (response?.ok && response.payload) {
        putPendingUpload({
          filename: response.payload.filename,
          content: response.payload.content,
          createdAt: response.payload.createdAt ?? Date.now(),
          fromConversationId: '',
          attempts: 0,
          lineageId: response.payload.lineageId,
        });
      } else if (response?.reason === 'expired') {
        claimError = '挂载文件已过期，请回到来源网页重新发起';
      }
    } catch {
      // 扩展上下文失效或页面不是由扩展打开：静默
    }
  };

  await claimCrossTabPayload();

  /** 等待期只做结构判断：与正式划词共用 inspectSelection，不跑 Markdown 转换 */
  const actionableRange = (): Range | null => {
    const inspected = inspectSelection(adapter);
    return inspected.ok ? inspected.range.cloneRange() : null;
  };

  const restoreSelection = () => {
    if (!pendingRange || !pendingRange.startContainer.isConnected) return false;
    const selection = window.getSelection();
    if (!selection || !selection.isCollapsed) return false;
    selection.removeAllRanges();
    selection.addRange(pendingRange);
    return true;
  };

  /** 切换对话：先撤页面写入，等新内容稳定再恢复 */
  const suspendThenResume = async (): Promise<void> => {
    if (!store) return;
    const target = store;
    const seq = navSeq;
    target.suspendForNavigation();
    await waitForStable(adapter, () => seq !== navSeq);
    if (seq !== navSeq || store !== target) return;
    await target.resumeAfterStable();
    void attachController?.run('boot');
  };

  /**
   * 稳定后才创建 host/style/页面属性。
   * 等待期间路由变化会取消这一轮，重新等新页面稳定。
   */
  const activate = (): Promise<void> => {
    if (store) return Promise.resolve();
    if (activating) return activating;

    activating = (async () => {
      const skipWait = Boolean(peekPendingUpload());
      if (!skipWait) {
        while (!store) {
          const seq = navSeq;
          await waitForStable(adapter, () => seq !== navSeq);
          if (seq !== navSeq) continue; // 路由变了，重新等
          break;
        }
      }
      if (store) return;

      const startSeq = navSeq;
      const conversationId = adapter.getConversationId();
      const [annotations, messages] = await Promise.all([
        loadAnnotations(conversationId),
        loadMessages(conversationId),
      ]);

      const host = createUiHost({
        theme: settings.theme,
        squeezeTarget: () => resolveSqueezeTarget(adapter),
      });
      const nextStore = new AppStore(adapter, settings, {
        annotations,
        messages,
        conversationId,
        title: adapter.getConversationTitle(),
        resolvedTheme: host.getResolvedTheme(),
      });
      store = nextStore;

      attachController = new AttachController(adapter, {
        onStage: (stage, detail) => nextStore.setAttachStage(stage, detail),
        onSuccess: (payload) => {
          nextStore.notify(`已挂载 ${payload.filename}，未发送`);
          nextStore.bindAttachedChain(payload);
        },
        onFailure: (notice) => nextStore.setAttachFailure(notice),
      });
      nextStore.registerAttachRunner((mode) => {
        void attachController?.run(mode);
      });

      createRoot(host.container).render(<App store={nextStore} host={host} />);

      cleanups.push(
        host.onThemeChange((theme) => nextStore.setResolvedTheme(theme)),
        attachSelectionListeners(nextStore),
        watchDom(nextStore, adapter),
      );

      await nextStore.harvestNow();
      nextStore.markReady();
      nextStore.updateBadge();

      // 用户是在等待期划词的：选区可能已被浏览器收回，恢复后再出工具栏
      restoreSelection();
      nextStore.refreshSelection();

      void attachController.run('boot');

      // 数据加载期间路由又变了：立刻进入下一轮等待
      if (startSeq !== navSeq) void suspendThenResume();
    })().finally(() => {
      activating = null;
    });

    return activating;
  };

  // —— 等待期唯一允许的监听（不写任何页面属性）
  const onEarlyPointerUp = () => {
    if (store) return;
    requestAnimationFrame(() => {
      if (store) return;
      const range = actionableRange();
      if (!range) return;
      pendingRange = range;
      void activate();
    });
  };
  document.addEventListener('pointerup', onEarlyPointerUp, true);

  chrome.runtime.onMessage.addListener((message: { type?: string }) => {
    if (message?.type !== 'aidn:toggle') return;
    if (store) {
      store.toggleOpen();
      return;
    }
    void activate().then(() => store?.toggleOpen());
  });

  cleanups.push(
    watchRoute(adapter, () => {
      navSeq += 1;
      if (store) {
        void suspendThenResume();
        return;
      }
      void activate();
    }),
  );

  window.addEventListener('beforeunload', () => {
    cleanups.forEach((fn) => fn());
    document.removeEventListener('pointerup', onEarlyPointerUp, true);
  });

  try {
    await activate();
    const finalStore = store as AppStore | null;
    if (claimError && finalStore) finalStore.notify(claimError, 'warn');
  } catch (error) {
    window.__aidnLoaded = false;
    console.error('[AI 决策摘要] 初始化失败', error);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void bootstrap(), { once: true });
} else {
  void bootstrap();
}
