import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { isEditableTarget, isFindShortcut, matchAttitudeShortcut } from '../../core/shortcuts';
import type { UiHost } from '../host';
import type { AppStore } from '../store';
import { CollapsedRail, Panel } from './Panel';
import { BackupDialog } from './BackupDialog';
import { DataDialog } from './DataDialog';
import { ExportDialog } from './ExportDialog';
import { SettingsDialog } from './SettingsDialog';
import { SelectionToolbar } from './Toolbar';

interface Props {
  store: AppStore;
  host: UiHost;
}

export function App({ store, host }: Props) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);

  // 内容未稳定时撤销所有页面级写入；稳定后再应用布局与标记。
  // 用 layout effect 与首帧同批写入：就绪瞬间直接呈现分栏，不先闪一帧覆盖。
  useLayoutEffect(() => {
    if (!state.contentReady) {
      host.suspendPage();
      return;
    }
    // 注意是 committedWidth：拖动过程中正文不跟着每一帧重排
    host.setLayout({ open: state.open, width: state.committedWidth, squeeze: state.settings.squeezePage });
    host.setHighlightMode(state.settings.highlightMode);
  }, [
    host,
    state.contentReady,
    state.open,
    state.committedWidth,
    state.settings.squeezePage,
    state.settings.highlightMode,
  ]);

  // 用 layout effect：从手动切回「跟随」时不能先闪一帧旧主题
  useLayoutEffect(() => {
    host.setThemePreference(state.settings.theme);
  }, [host, state.settings.theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (state.exportOpen) store.closeExport();
        else if (state.newChatOpen) store.closeNewChat();
        else if (state.settingsOpen) store.toggleSettings();
        else if (state.dataOpen) store.closeData();
        else if (state.backupOpen) store.closeBackup();
        else store.hideToolbar();
        return;
      }

      // 快捷键保护：关闭、弹窗打开、焦点在可编辑元素内时一律不响应
      if (!state.settings.shortcutsEnabled) return;
      if (state.exportOpen || state.newChatOpen || state.settingsOpen || state.dataOpen || state.backupOpen) return;
      if (isEditableTarget(event.target)) return;

      const attitude = matchAttitudeShortcut(event, state.settings.shortcutPreset);
      if (attitude) {
        if (!state.toolbar) return;
        event.preventDefault();
        void store.applyAttitude(attitude);
        return;
      }

      if (state.open && isFindShortcut(event)) {
        const searchInput = document
          .getElementById('ai-decision-notes-root')
          ?.shadowRoot?.querySelector<HTMLInputElement>('.aidn-search input');
        if (!searchInput) return;
        event.preventDefault();
        searchInput.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [
    store,
    state.exportOpen,
    state.newChatOpen,
    state.settingsOpen,
    state.dataOpen,
    state.backupOpen,
    state.settings.shortcutsEnabled,
    state.settings.shortcutPreset,
    state.open,
    state.toolbar,
  ]);

  return (
    <>
      {state.toolbar ? (
        <SelectionToolbar
          toolbar={state.toolbar}
          store={store}
          shortcutModifier={
            state.settings.shortcutsEnabled
              ? state.settings.shortcutPreset === 'ctrl-alt'
                ? 'Ctrl+Alt'
                : 'Alt'
              : null
          }
        />
      ) : null}

      {state.open ? <Panel state={state} store={store} /> : <CollapsedRail state={state} store={store} />}

      {state.exportOpen ? <ExportDialog state={state} store={store} intent="download" /> : null}
      {state.newChatOpen ? <ExportDialog state={state} store={store} intent="attach" /> : null}
      {state.settingsOpen ? <SettingsDialog state={state} store={store} /> : null}
      {state.dataOpen ? <DataDialog state={state} store={store} /> : null}
      {state.backupOpen ? <BackupDialog state={state} store={store} /> : null}

      {state.busy ? (
        <div className="aidn-busy">
          <span className="aidn-spinner" aria-hidden="true" />
          {state.busy}
        </div>
      ) : null}

      {state.toast ? (
        <div
          className="aidn-toast"
          data-kind={state.toast.kind}
          data-action={state.toast.action ? 'true' : undefined}
          role="status"
          key={state.toast.id}
        >
          <span className="aidn-toast__text">{state.toast.text}</span>
          {state.toast.action ? (
            <button type="button" className="aidn-toast__action" onClick={state.toast.action.run}>
              {state.toast.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
