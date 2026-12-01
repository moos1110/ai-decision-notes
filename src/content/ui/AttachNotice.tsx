import type { AttachNotice } from '../../shared/types';
import type { AppStore } from '../store';

interface Props {
  notice: AttachNotice;
  store: AppStore;
}

/** 挂载失败时的面板内提示：只提供重试 / 下载 / 关闭，绝不自动下载或写入输入框 */
export function AttachNoticeBar({ notice, store }: Props) {
  return (
    <div className="aidn-notice" role="alert">
      <div className="aidn-notice__body">
        <div className="aidn-notice__title">未能把 {notice.filename} 挂到新对话的输入框</div>
        <div className="aidn-notice__desc">
          {notice.reason}
          {notice.attempts > 1 ? `（第 ${notice.attempts} 次尝试）` : ''}
        </div>
      </div>
      <div className="aidn-notice__actions">
        {notice.retryable ? (
          <button type="button" className="aidn-notice__btn" onClick={() => store.retryAttach()}>
            重试
          </button>
        ) : null}
        <button type="button" className="aidn-notice__btn" onClick={() => store.downloadPendingAttach()}>
          下载 .md
        </button>
        <button
          type="button"
          className="aidn-notice__btn aidn-notice__btn--icon"
          onClick={() => store.dismissAttach()}
          aria-label="关闭提示"
        >
          ×
        </button>
      </div>
    </div>
  );
}
