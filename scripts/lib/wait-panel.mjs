/**
 * 面板在内容稳定后才挂载，且切换对话时会短暂进入 data-ready="false"。
 * 所有脚本都应等到 data-ready="true" 再断言，不能靠固定 sleep。
 */
export async function waitForPanel(page, timeout = 20000) {
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById('ai-decision-notes-root')
          ?.shadowRoot?.querySelector('.aidn-panel[data-ready="true"]'),
      ),
    { timeout },
  );
}
