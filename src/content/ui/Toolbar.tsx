import { ATTITUDE_ORDER, ATTITUDES } from '../../shared/constants';
import type { Attitude } from '../../shared/types';
import type { AppStore, ToolbarState } from '../store';

interface Props {
  toolbar: ToolbarState;
  store: AppStore;
  /** 快捷键修饰键提示（如 Alt / Ctrl+Alt）；null 表示不显示键帽 */
  shortcutModifier: string | null;
}

export function SelectionToolbar({ toolbar, store, shortcutModifier }: Props) {
  const onPick = (attitude: Attitude) => {
    void store.applyAttitude(attitude);
  };

  return (
    <div
      className="aidn-toolbar"
      style={{ left: toolbar.left, top: toolbar.top }}
      role="toolbar"
      aria-label="标注这段 AI 回复的态度"
      // 阻止默认行为以保住页面选区，避免点击按钮时选区被清空
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
    >
      {ATTITUDE_ORDER.map((key, index) => {
        const meta = ATTITUDES[key];
        return (
          <button
            key={key}
            type="button"
            className="aidn-toolbar__btn"
            data-attitude={key}
            title={shortcutModifier ? `${meta.desc} · ${shortcutModifier}+${index + 1}` : meta.desc}
            onClick={() => onPick(key)}
          >
            <span className="aidn-toolbar__ico" aria-hidden="true">
              {meta.icon}
            </span>
            {meta.shortLabel}
            {shortcutModifier ? <kbd className="aidn-toolbar__key">{index + 1}</kbd> : null}
          </button>
        );
      })}
    </div>
  );
}
