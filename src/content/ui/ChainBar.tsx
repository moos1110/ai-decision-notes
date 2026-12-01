import { hopLabel } from '../../core/continuation';
import type { AppState, AppStore } from '../store';

interface Props {
  state: AppState;
  store: AppStore;
}

/**
 * 面板顶部的接续状态条。
 * 只做「告知 + 断开/恢复」，不参与导出逻辑本身；断开不会改动任何批注与消息。
 */
export function ChainBar({ state, store }: Props) {
  const chain = state.chain;
  if (!chain || !chain.hops.length) return null;

  const total = chain.hops.length;
  const latest = chain.hops[total - 1];
  const titles = chain.hops
    .map((hop, index) => `${hopLabel(index, total)}：${hop.conversation.title}`)
    .join('\n');

  return (
    <div
      className="aidn-chain"
      data-enabled={chain.enabled}
      title={`${titles}${chain.truncated ? '\n（较早的记录已被清理）' : ''}`}
    >
      <span className="aidn-chain__icon" aria-hidden="true">
        ⛓
      </span>
      <div className="aidn-chain__body">
        <div className="aidn-chain__text">
          {chain.enabled ? `接续自 ${total} 段对话` : `已断开接续（${total} 段对话）`}
          {chain.truncated ? <span className="aidn-chain__warn">· 较早记录已缺失</span> : null}
        </div>
        <div className="aidn-chain__sub">
          {chain.source === 'attachment' ? '按附件文件名识别' : '由挂载自动记录'} · 最近：{latest.conversation.title}
        </div>
      </div>
      <button
        type="button"
        className="aidn-chain__btn"
        onClick={() => void store.setChainEnabled(!chain.enabled)}
        title={chain.enabled ? '本次导出不再继承此前对话（可随时恢复）' : '恢复继承此前对话'}
      >
        {chain.enabled ? '断开' : '恢复'}
      </button>
    </div>
  );
}
