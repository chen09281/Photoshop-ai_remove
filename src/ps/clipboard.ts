/**
 * 兼容 Adobe UXP 与标准浏览器的剪贴板纯文本读取工具
 * （UXP 的 navigator.clipboard.readText() 在不同版本可能返回 string 或 { 'text/plain': string }）
 */
export async function readClipboardText(): Promise<string> {
  const cb = (
    globalThis as unknown as { navigator?: { clipboard?: Record<string, unknown> } }
  ).navigator?.clipboard;
  if (!cb) {
    throw new Error('当前环境不支持剪贴板 API，请直接在输入框中按 Command+V 粘贴');
  }

  if (typeof cb.readText === 'function') {
    const res = await (cb.readText as () => Promise<unknown>)();
    if (typeof res === 'string') {
      return res;
    }
    if (res && typeof res === 'object') {
      const rec = res as Record<string, unknown>;
      if (typeof rec['text/plain'] === 'string') {
        return rec['text/plain'];
      }
    }
  }

  if (typeof cb.read === 'function') {
    const res = await (cb.read as () => Promise<unknown>)();
    if (res && typeof res === 'object') {
      const rec = res as Record<string, unknown>;
      if (typeof rec['text/plain'] === 'string') {
        return rec['text/plain'];
      }
    }
  }

  throw new Error('未能读取剪贴板文本，请直接在下方文本框中按 Command+V 粘贴');
}
