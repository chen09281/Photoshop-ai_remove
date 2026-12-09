import { getHostModules, isInsidePhotoshop } from './uxpRuntime';

/**
 * 监听 Photoshop 选区、图层切换与文档打开/关闭事件，
 * 并在事件触发时做轻量防抖，通知 UI 同步当前文档状态。
 */
export function subscribePhotoshopEvents(onChange: () => void): () => void {
  if (!isInsidePhotoshop()) {
    return () => {};
  }

  const { photoshop } = getHostModules();
  const events = [
    'set',
    'select',
    'make',
    'delete',
    'open',
    'close',
    'crop',
    'canvasSize',
    'inverse',
    'addTo',
    'subtractFrom',
    'intersectWith',
    'deselect',
    'selectAll',
  ];

  let timer: ReturnType<typeof setTimeout> | null = null;
  const handler = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      onChange();
    }, 150);
  };

  try {
    photoshop.action.addNotificationListener(events, handler);
  } catch {
    // 某些低版本 PS 事件名差异容错
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', handler);
  }

  return () => {
    if (timer) clearTimeout(timer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', handler);
    }
    try {
      photoshop.action.removeNotificationListener(events, handler);
    } catch {
      // 忽略清理异常
    }
  };
}
