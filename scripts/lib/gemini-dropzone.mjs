/**
 * 给 Gemini 新对话夹具注入一个「仿真站点」，结构与真实 DOM 一致：
 * - 外层 [file-drop-zone] 宿主只负责拖拽态与遮罩（dragenter 后下一帧渲染）；
 * - 内层 .text-input-field 才是真正消费 drop、插入附件 chip 的节点；
 * - drop 必须跨帧（遮罩已渲染）且 dataTransfer.files 有文件才接受；
 * - 类型含 `;` 直接拒，复刻站点对 MIME 的严格校验；
 * - 每次事件记到 __aidnDropLog，带 phase（host/field）与 target。
 *
 * 旧版把 chip 插在宿主上，测试会自证；现在宿主收到 drop 不会产出附件。
 */
export function withGeminiDropZone(html) {
  return html.replace(
    '</body>',
    `<script>
(() => {
  const host = document.querySelector('[file-drop-zone]');
  const field = document.querySelector('.text-input-field');
  const indicator = document.querySelector('file-drop-indicator');
  if (!host || !field) return;

  window.__aidnDropLog = [];
  let dragging = false;
  let lastDropAt = 0;

  const classNameOf = (el) => (typeof el.className === 'string' ? el.className : el.tagName || '');

  const record = (phase) => (event) => {
    const dt = event.dataTransfer;
    let types = [];
    try { types = dt ? Array.from(dt.types || []) : []; } catch { types = []; }
    window.__aidnDropLog.push({
      type: event.type,
      phase,
      target: classNameOf(event.target),
      current: classNameOf(event.currentTarget),
      t: performance.now(),
      clientX: event.clientX,
      clientY: event.clientY,
      types,
      files: dt && dt.files ? dt.files.length : 0,
      overlay: Boolean(indicator && indicator.querySelector('.overlay-container')),
    });
  };

  const hasFiles = (event) => {
    const dt = event.dataTransfer;
    if (!dt) return false;
    try { return Array.from(dt.types || []).includes('Files'); } catch { return false; }
  };

  const renderOverlay = () => {
    if (!indicator || indicator.querySelector('.overlay-container')) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay-container';
    indicator.appendChild(overlay);
    host.classList.add('xap-drag-in-progress');
  };

  const clearDrag = () => {
    dragging = false;
    host.classList.remove('xap-drag-in-progress');
    if (indicator) indicator.textContent = '';
  };

  host.addEventListener('dragenter', (event) => {
    record('host')(event);
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragging = true;
    requestAnimationFrame(renderOverlay);
  });

  host.addEventListener('dragover', (event) => {
    record('host')(event);
    if (!dragging) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });

  host.addEventListener('dragleave', (event) => {
    record('host')(event);
    clearDrag();
  });

  host.addEventListener('dragend', (event) => {
    record('host')(event);
    // 回归 1.1.2：drop 后立刻 dragend 会被站点当成取消上传
    if (performance.now() - lastDropAt < 10) {
      field.querySelector('.uploader-file-preview-container')?.remove();
    }
    clearDrag();
  });

  // 真实页面：宿主收到 drop 也不会产附件，只记录
  host.addEventListener('drop', (event) => {
    record('host')(event);
  });

  // 真正的文件接收者在内层
  field.addEventListener('drop', (event) => {
    record('field')(event);
    const dt = event.dataTransfer;
    const file = dt && dt.files ? dt.files[0] : null;
    if (!dragging || !indicator || !indicator.querySelector('.overlay-container')) return;
    if (!file) return;
    const type = file.type || '';
    if (type.includes(';')) return;
    if (type !== '' && type !== 'text/markdown' && type !== 'text/plain') return;

    event.preventDefault();
    const name = file.name;
    lastDropAt = performance.now();
    clearDrag();
    if (field.querySelector('.uploader-file-preview-container')) return;

    const wrap = document.createElement('div');
    wrap.className = 'uploader-file-preview-container';
    const inner = document.createElement('div');
    inner.className = 'attachment-preview-wrapper';
    inner.textContent = name;
    wrap.appendChild(inner);
    field.appendChild(wrap);

    window.__aidnDropLog.push({
      type: 'chip',
      phase: 'field',
      name,
      mime: type,
      t: performance.now(),
    });
  });
})();
</script></body>`,
  );
}
