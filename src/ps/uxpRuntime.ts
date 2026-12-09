/* eslint-disable @typescript-eslint/no-explicit-any */

export interface UxpHostModules {
  photoshop: any | null;
  uxp: any | null;
}

let cachedModules: UxpHostModules | null = null;

/**
 * 安全获取 Photoshop 与 UXP 宿主模块。
 * 在非 Photoshop 环境（如浏览器预览或 Vitest 单元测试）下返回 null。
 */
export function getHostModules(): UxpHostModules {
  if (cachedModules) {
    return cachedModules;
  }

  try {
    const req = (globalThis as any).require;
    if (typeof req === 'function') {
      const photoshop = req('photoshop');
      const uxp = req('uxp');
      cachedModules = { photoshop, uxp };
      return cachedModules;
    }
  } catch {
    // 非 UXP 宿主环境
  }

  cachedModules = { photoshop: null, uxp: null };
  return cachedModules;
}

export function isInsidePhotoshop(): boolean {
  return Boolean(getHostModules().photoshop?.app);
}
