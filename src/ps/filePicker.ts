/* eslint-disable @typescript-eslint/no-explicit-any */
import { getHostModules, isInsidePhotoshop } from './uxpRuntime';

export interface PickedBinaryFile {
  name: string;
  bytes: Uint8Array;
}

export interface PickedTextFile {
  name: string;
  text: string;
}

/**
 * 跨环境选择本地图片文件：
 * - 在 Photoshop UXP 中优先使用官方 uxp.storage.localFileSystem.getFileForOpening
 * - 在普通浏览器环境降级使用 <input type="file">
 */
export async function pickImageFile(): Promise<PickedBinaryFile | null> {
  if (isInsidePhotoshop()) {
    const { uxp } = getHostModules();
    const fs = uxp?.storage?.localFileSystem;
    const formats = uxp?.storage?.formats;
    if (fs?.getFileForOpening) {
      const entry = await fs.getFileForOpening({
        types: ['png', 'jpg', 'jpeg', 'webp'],
      });
      if (!entry) return null;
      const buf = await entry.read({ format: formats?.binary ?? 'binary' });
      return {
        name: entry.name || 'reference.png',
        bytes: new Uint8Array(buf),
      };
    }
  }

  return pickViaBrowserInput('image/png,image/jpeg,image/webp', 'binary');
}

/**
 * 跨环境选择本地 JSON 文件（用于导入自定义 ComfyUI Workflow）
 */
export async function pickJsonFile(): Promise<PickedTextFile | null> {
  if (isInsidePhotoshop()) {
    const { uxp } = getHostModules();
    const fs = uxp?.storage?.localFileSystem;
    const formats = uxp?.storage?.formats;
    if (fs?.getFileForOpening) {
      const entry = await fs.getFileForOpening({ types: ['json'] });
      if (!entry) return null;
      const text = await entry.read({ format: formats?.utf8 ?? 'utf8' });
      return {
        name: entry.name || 'workflow.json',
        text: String(text),
      };
    }
  }

  return pickViaBrowserInput('application/json,.json', 'text');
}

/**
 * 跨环境保存 JSON 文件（用于导出插件 API 配置）
 */
export async function saveJsonFile(defaultFileName: string, content: string): Promise<string | null> {
  if (isInsidePhotoshop()) {
    const { uxp } = getHostModules();
    const fs = uxp?.storage?.localFileSystem;
    const formats = uxp?.storage?.formats;
    if (fs?.getFileForSaving) {
      const entry = await fs.getFileForSaving(defaultFileName, { types: ['json'] });
      if (!entry) return null;
      await entry.write(content, { format: formats?.utf8 ?? 'utf8' });
      return entry.name || defaultFileName;
    }
  }

  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = defaultFileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return defaultFileName;
}

function pickViaBrowserInput(accept: string, mode: 'binary'): Promise<PickedBinaryFile | null>;
function pickViaBrowserInput(accept: string, mode: 'text'): Promise<PickedTextFile | null>;
function pickViaBrowserInput(
  accept: string,
  mode: 'binary' | 'text'
): Promise<PickedBinaryFile | PickedTextFile | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      if (mode === 'text') {
        resolve({ name: file.name, text: await file.text() });
      } else {
        resolve({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
      }
    };
    input.click();
  });
}
