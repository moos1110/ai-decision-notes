import 'fake-indexeddb/auto';

// jsdom 未实现 scrollIntoView
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// jsdom 未实现 PointerEvent 的完整构造函数，补一个最小实现供组件逻辑使用
if (typeof window.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    pointerId: number;
    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 1;
    }
  }
  // @ts-expect-error 测试环境补丁
  window.PointerEvent = PointerEventPolyfill;
}
