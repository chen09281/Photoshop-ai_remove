import type { AllProvidersConfig, IImageProvider, ProviderKind } from '../types/provider';
import { ComfyUIProvider } from './comfyuiProvider';
import { NanoBananaProvider } from './nanoBananaProvider';
import { OpenAIImageProvider } from './openaiImageProvider';
import { SDWebUIProvider } from './sdWebuiProvider';

export function createProvider(
  kind: ProviderKind,
  config: AllProvidersConfig
): IImageProvider {
  switch (kind) {
    case 'nano-banana':
      return new NanoBananaProvider(config.nanoBanana);
    case 'openai-image':
      return new OpenAIImageProvider(config.openaiImage);
    case 'localgen-studio':
      return new OpenAIImageProvider(config.localgenStudio, {
        id: 'localgen-studio',
        displayName: 'LocalGen Studio (本地桌面 App)',
        isLocal: true,
      });
    case 'comfyui':
      return new ComfyUIProvider(config.comfyui);
    case 'sd-webui':
      return new SDWebUIProvider(config.sdWebui);
  }
}

export const PROVIDER_META: Record<
  ProviderKind,
  { label: string; shortLabel: string; isLocal: boolean; badge: string }
> = {
  'nano-banana': {
    label: 'Nano Banana (Gemini Image)',
    shortLabel: 'Nano Banana',
    isLocal: false,
    badge: '云端',
  },
  'openai-image': {
    label: 'Image2 / OpenAI 兼容',
    shortLabel: 'Image2 / OpenAI',
    isLocal: false,
    badge: '云端',
  },
  'localgen-studio': {
    label: 'LocalGen Studio (本地桌面 App)',
    shortLabel: 'LocalGen Studio',
    isLocal: true,
    badge: '本地',
  },
  comfyui: {
    label: '本地 ComfyUI',
    shortLabel: 'ComfyUI',
    isLocal: true,
    badge: '本地',
  },
  'sd-webui': {
    label: '本地 SD WebUI / Forge',
    shortLabel: 'SD WebUI',
    isLocal: true,
    badge: '本地',
  },
};
