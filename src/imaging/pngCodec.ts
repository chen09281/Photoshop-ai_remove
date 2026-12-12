import jpeg from 'jpeg-js';
import UPNG from 'upng-js';
import { resizeRGBA } from './cropper';

export interface DecodedRgbaImage {
  rgba: Uint8Array;
  width: number;
  height: number;
}

/** 将 RGBA 像素数组编码为无损 PNG 字节 */
export function encodeRgbaToPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const buffer = rgba.buffer.slice(rgba.byteOffset, rgba.byteOffset + rgba.byteLength) as ArrayBuffer;
  const encoded = UPNG.encode([buffer], width, height, 0);
  return new Uint8Array(encoded);
}

/** 判断字节是否为 JPEG 格式（魔数 FF D8 FF） */
export function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** 上传时按文件签名区分参考图格式，画布与蒙版默认为 PNG。 */
export function imageMimeType(bytes: Uint8Array): string {
  if (isJpegBytes(bytes)) return 'image/jpeg';
  if (bytes.length >= 12 &&
      String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return 'image/png';
}

/** 将 PNG 或 JPEG 字节统一解码为 RGBA 像素数组（兼容 Gemini / OpenAI 返回 JPEG 的场景） */
export function decodeImageToRgba(imageBytes: Uint8Array): DecodedRgbaImage {
  if (isJpegBytes(imageBytes)) {
    const decoded = jpeg.decode(imageBytes, { useTArray: true, formatAsRGBA: true });
    if (!decoded || !decoded.data || !decoded.width || !decoded.height) {
      throw new Error('JPEG 解码失败：未包含有效像素数据');
    }
    return {
      rgba: new Uint8Array(decoded.data),
      width: decoded.width,
      height: decoded.height,
    };
  }

  const buffer = imageBytes.buffer.slice(
    imageBytes.byteOffset,
    imageBytes.byteOffset + imageBytes.byteLength
  ) as ArrayBuffer;
  const decoded = UPNG.decode(buffer);
  const frames = UPNG.toRGBA8(decoded);
  if (!frames || frames.length === 0) {
    throw new Error('PNG 解码失败：未包含有效图像帧');
  }
  return {
    rgba: new Uint8Array(frames[0]),
    width: decoded.width,
    height: decoded.height,
  };
}

/** 兼容旧调用名：自动支持 PNG 与 JPEG 解码 */
export function decodePngToRgba(imageBytes: Uint8Array): DecodedRgbaImage {
  return decodeImageToRgba(imageBytes);
}

/** Uint8Array -> Base64 字符串（大数组安全分片，避免调用栈溢出） */
export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/** Base64 字符串 -> Uint8Array */
export function base64ToUint8(base64: string): Uint8Array {
  const clean = base64.includes(',') ? base64.split(',')[1] : base64;
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** 将 PNG 字节转换为可直接放入 <img src> 的 Data URL */
export function pngBytesToDataUrl(pngBytes: Uint8Array, mimeType = 'image/png'): string {
  return `data:${mimeType};base64,${uint8ToBase64(pngBytes)}`;
}

/** 生成用于变体面板展示的小尺寸缩略图 Data URL */
export function createThumbnailDataUrl(
  imageBytes: Uint8Array,
  maxThumbEdge = 192
): string {
  const fallbackMime = imageMimeType(imageBytes);
  if (fallbackMime === 'image/webp') return pngBytesToDataUrl(imageBytes, fallbackMime);
  try {
    const { rgba, width, height } = decodeImageToRgba(imageBytes);
    const longest = Math.max(width, height);
    if (longest <= maxThumbEdge) {
      return pngBytesToDataUrl(imageBytes, fallbackMime);
    }
    const scale = maxThumbEdge / longest;
    const tw = Math.max(1, Math.round(width * scale));
    const th = Math.max(1, Math.round(height * scale));
    const resized = resizeRGBA(rgba, width, height, tw, th);
    const thumbPng = encodeRgbaToPng(resized, tw, th);
    return pngBytesToDataUrl(thumbPng, 'image/png');
  } catch {
    return pngBytesToDataUrl(imageBytes, fallbackMime);
  }
}
