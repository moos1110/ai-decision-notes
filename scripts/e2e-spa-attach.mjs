import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 回归「新对话挂载」的 SPA 竞态：
 * URL 立刻变成 '/'、旧线程 DOM 延迟卸载时，绝不能把文件写进旧 composer。
 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/spa-new-chat.html', 'utf8');
const PROFILE = './.e2e-tmp/aidn/profile-spa';
const OUT = './.e2e-tmp/aidn/spa';
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const browser = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  executablePath: chromium.executablePath(),
  acceptDownloads: true,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--window-position=-2400,-2400',
    '--window-size=1440,900',
  ],
  viewport: { width: 1440, height: 900 },
});

await browser.route('https://chatgpt.com/**', async (route) => {
  const url = route.request().url();
  if (url.includes('/cdn/') || url.endsWith('.svg') || url.endsWith('.ico')) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: FIXTURE,
  });
});

async function openChat(page) {
  await page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    window.__oldForm = document.querySelector('form[data-composer-placement="thread"]');
    [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('新对话'))?.click();
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-dialog__foot button') ?? [])]
      .find((b) => b.textContent?.includes('新开对话并挂载文件'))
      ?.click();
  });
}

async function oldFormState(page) {
  return page.evaluate(() => {
    const form = window.__oldForm;
    if (!form) return null;
    const input = form.querySelector('input[type="file"][aria-label="附加文件"]');
    const box = form.querySelector('[data-composer-attachments]');
    return {
      connected: form.isConnected,
      files: input?.files?.length ?? -1,
      chips: box?.children.length ?? -1,
    };
  });
}

async function homeFormState(page) {
  return page.evaluate(() => {
    const form = document.querySelector('form[data-composer-placement="home"]');
    if (!form) return null;
    const box = form.querySelector('[data-composer-attachments]');
    return {
      visible: form.getBoundingClientRect().height > 0,
      chips: box?.children.length ?? -1,
      chipText: box?.textContent?.slice(0, 80) ?? '',
      pending: Boolean(sessionStorage.getItem('aidn:pending-upload')),
    };
  });
}

async function waitForToast(page, pattern, timeout = 6000) {
  return page.evaluate(
    async ({ source, limit }) => {
      const re = new RegExp(source);
      const root = () => document.getElementById('ai-decision-notes-root')?.shadowRoot;
      const startedAt = Date.now();
      while (Date.now() - startedAt < limit) {
        const text = root()?.querySelector('.aidn-toast')?.textContent ?? '';
        if (re.test(text)) return text;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      return null;
    },
    { source: pattern, limit: timeout },
  );
}

async function runScenario(name, { url, readyTimeout, expect: expected }) {
  const page = await browser.newPage();
  const downloads = [];
  page.on('download', (d) => downloads.push(d.suggestedFilename()));
  page.on('pageerror', (err) => console.log(`[${name}][pageerror]`, err.message));

  if (readyTimeout) {
    await page.addInitScript((value) => localStorage.setItem('aidn:ready-timeout', String(value)), readyTimeout);
  }

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await waitForPanel(page);

  await openChat(page);
  // toast 只活 2.6s，必须从点击确认的那一刻开始等，不能等 2.5s 之后再找
  // 整页跳转的场景会销毁执行上下文，这里吞掉异常，稍后在新页面上重试
  const toastPromise =
    expected === 'failure' ? Promise.resolve(null) : waitForToast(page, '已挂载').catch(() => null);
  await page.waitForTimeout(2500); // 落在「URL 已变 / 旧 DOM 未卸载」的窗口内

  const during = await oldFormState(page);
  const duringHome = await homeFormState(page);
  console.log(`[${name}] after 2.5s:`, JSON.stringify({ during, duringHome, url: page.url() }));

  let notice = null;
  let final = null;
  let downloadsBeforeClick = 0;
  let toast = await toastPromise;
  if (!toast && expected !== 'failure') {
    // noop 场景会走整页跳转，toast 出现在新页面上
    toast = await waitForToast(page, '已挂载', 5000);
    console.log(`[${name}] toast after navigation:`, JSON.stringify(toast));
  }

  if (expected === 'success' || expected === 'success-after-reload') {
    await page.waitForTimeout(3000);
    final = { old: await oldFormState(page), home: await homeFormState(page), url: page.url() };
    notice = await page.evaluate(() => {
      const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
      const bar = root?.querySelector('.aidn-notice');
      return bar ? { text: bar.textContent?.slice(0, 120) } : null;
    });
    console.log(`[${name}] toast:`, JSON.stringify(toast));
    console.log(`[${name}] notice after success:`, JSON.stringify(notice));
    console.log(`[${name}] final:`, JSON.stringify(final));
  } else {
    await page.waitForTimeout(3500);
    notice = await page.evaluate(() => {
      const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
      const bar = root?.querySelector('.aidn-notice');
      return bar ? { text: bar.textContent?.slice(0, 120), buttons: [...bar.querySelectorAll('button')].map((b) => b.textContent) } : null;
    });
    console.log(`[${name}] notice:`, JSON.stringify(notice));
    // 关键：点击「下载」之前必须一次下载都没有，否则就是又出现了自动下载
    downloadsBeforeClick = downloads.length;
    console.log(`[${name}] downloads before click:`, downloadsBeforeClick);

    if (notice) {
      await page.evaluate(() => {
        const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
        [...(root?.querySelectorAll('.aidn-notice button') ?? [])].find((b) => b.textContent?.includes('下载'))?.click();
      });
      await page.waitForTimeout(1500);
    }
    console.log(`[${name}] downloads:`, JSON.stringify(downloads));
    await page.screenshot({ path: `${OUT}/${name}.png` });
  }

  // 核心断言
  const results = {
    oldUntouched: during ? during.files === 0 && during.chips === 0 : true,
    // 失败场景：点「下载」前 0 次，点后恰好 1 次；成功场景：全程 0 次
    noDownload:
      expected === 'failure'
        ? downloadsBeforeClick === 0 && downloads.length === 1
        : downloads.length === 0,
    success: expected === 'failure' ? Boolean(notice) : (final?.home?.chips ?? 0) >= 1,
    pendingCleared: expected === 'failure' ? Boolean(notice) : final?.home?.pending === false,
    // 写入成功就必须提示成功、且不能残留失败横幅
    toastOk: expected === 'failure' ? true : Boolean(toast && toast.includes('已挂载') && toast.includes('未发送')),
    noNotice: expected === 'failure' ? true : notice === null,
  };
  console.log(`[${name}] checks:`, JSON.stringify(results));
  if (!results.oldUntouched || !results.success || !results.noDownload || !results.toastOk || !results.noNotice) {
    throw new Error(`[${name}] 断言失败：${JSON.stringify(results)}`);
  }
  if (expected !== 'failure' && downloads.length) {
    throw new Error(`[${name}] 不应触发下载`);
  }

  await page.close();
  return results;
}

const base = 'https://chatgpt.com/c/conv-old-0001';
await runScenario('late', { url: `${base}?mode=late&delay=4000`, expect: 'success' });
await runScenario('instant', { url: `${base}?mode=instant`, expect: 'success' });
await runScenario('timeout', { url: `${base}?mode=broken`, readyTimeout: 2500, expect: 'failure' });
await runScenario('noop', { url: `${base}?mode=noop`, expect: 'success-after-reload' });

await browser.close();
console.log('SPA attach scenarios done');
