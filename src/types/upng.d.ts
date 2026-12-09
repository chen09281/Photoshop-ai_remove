declare module 'upng-js' {
  export interface DecodedPNG {
    width: number;
    height: number;
    depth: number;
    ctype: number;
    frames: Array<{ rect: { x: number; y: number; width: number; height: number } }>;
    data: Uint8Array;
  }

  export function encode(
    imgs: ArrayBuffer[],
    w: number,
    h: number,
    cnum: number,
    dels?: number[]
  ): ArrayBuffer;

  export function decode(buff: ArrayBuffer): DecodedPNG;

  export function toRGBA8(out: DecodedPNG): ArrayBuffer[];
}
