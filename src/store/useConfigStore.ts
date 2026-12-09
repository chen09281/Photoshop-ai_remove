import { create } from 'zustand';
import type {
  AllProvidersConfig,
  ComfyUIConfig,
  NanoBananaConfig,
  OpenAIImageConfig,
  ProviderKind,
  SDWebUIConfig,
} from '../types/provider';

const STORAGE_KEY = 'ps_ai_genfill_provider_config_v1';

export const DEFAULT_PROVIDERS_CONFIG: AllProvidersConfig = {
  activeProvider: 'nano-banana',
  nanoBanana: {
    enabled: true,
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKey: '',
    model: 'gemini-2.5-flash-image',
    protocol: 'gemini-native',
    customHeadersJson: '',
  },
  openaiImage: {
    enabled: true,
    baseUrl: 'https://api.openai.com',
    apiKey: '',
    model: 'gpt-image-1',
    quality: 'auto',
    customHeadersJson: '',
  },
  localgenStudio: {
    enabled: true,
    baseUrl: 'http://127.0.0.1:8788',
    apiKey: 'sk-localgen-m4',
    model: 'lama-cleaner',
    quality: 'auto',
    customHeadersJson: '',
  },
  comfyui: {
    enabled: true,
    baseUrl: 'http://127.0.0.1:8188',
    workflowPreset: 'flux-fill-inpaint',
    customWorkflowJson: '',
    nodeMapping: {
      imageNodeId: '12',
      maskNodeId: '15',
      positivePromptNodeId: '6',
      negativePromptNodeId: '7',
      samplerNodeId: '3',
    },
    steps: 24,
    cfg: 3.5,
  },
  sdWebui: {
    enabled: true,
    baseUrl: 'http://127.0.0.1:7860',
    checkpoint: '',
    samplerName: 'DPM++ 2M Karras',
    steps: 25,
    cfgScale: 7,
    inpaintingFill: 1,
    maskBlur: 8,
  },
};

function loadConfig(): AllProvidersConfig {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PROVIDERS_CONFIG;
    const parsed = JSON.parse(raw) as Partial<AllProvidersConfig>;
    return {
      activeProvider: parsed.activeProvider ?? DEFAULT_PROVIDERS_CONFIG.activeProvider,
      nanoBanana: { ...DEFAULT_PROVIDERS_CONFIG.nanoBanana, ...parsed.nanoBanana },
      openaiImage: { ...DEFAULT_PROVIDERS_CONFIG.openaiImage, ...parsed.openaiImage },
      localgenStudio: { ...DEFAULT_PROVIDERS_CONFIG.localgenStudio, ...parsed.localgenStudio },
      comfyui: {
        ...DEFAULT_PROVIDERS_CONFIG.comfyui,
        ...parsed.comfyui,
        nodeMapping: {
          ...DEFAULT_PROVIDERS_CONFIG.comfyui.nodeMapping,
          ...parsed.comfyui?.nodeMapping,
        },
      },
      sdWebui: { ...DEFAULT_PROVIDERS_CONFIG.sdWebui, ...parsed.sdWebui },
    };
  } catch {
    return DEFAULT_PROVIDERS_CONFIG;
  }
}

function persistConfig(config: AllProvidersConfig): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 忽略存储配额或无 localStorage 环境异常
  }
}

interface ConfigStoreState {
  config: AllProvidersConfig;
  setActiveProvider: (kind: ProviderKind) => void;
  updateNanoBanana: (patch: Partial<NanoBananaConfig>) => void;
  updateOpenAIImage: (patch: Partial<OpenAIImageConfig>) => void;
  updateLocalGenStudio: (patch: Partial<OpenAIImageConfig>) => void;
  updateComfyUI: (patch: Partial<ComfyUIConfig>) => void;
  updateSDWebUI: (patch: Partial<SDWebUIConfig>) => void;
  replaceConfig: (next: AllProvidersConfig) => void;
  resetDefaults: () => void;
}

export const useConfigStore = create<ConfigStoreState>((set) => ({
  config: loadConfig(),

  setActiveProvider: (kind) =>
    set((state) => {
      const next = { ...state.config, activeProvider: kind };
      persistConfig(next);
      return { config: next };
    }),

  updateNanoBanana: (patch) =>
    set((state) => {
      const next = {
        ...state.config,
        nanoBanana: { ...state.config.nanoBanana, ...patch },
      };
      persistConfig(next);
      return { config: next };
    }),

  updateOpenAIImage: (patch) =>
    set((state) => {
      const next = {
        ...state.config,
        openaiImage: { ...state.config.openaiImage, ...patch },
      };
      persistConfig(next);
      return { config: next };
    }),

  updateLocalGenStudio: (patch) =>
    set((state) => {
      const next = {
        ...state.config,
        localgenStudio: { ...state.config.localgenStudio, ...patch },
      };
      persistConfig(next);
      return { config: next };
    }),

  updateComfyUI: (patch) =>
    set((state) => {
      const next = {
        ...state.config,
        comfyui: { ...state.config.comfyui, ...patch },
      };
      persistConfig(next);
      return { config: next };
    }),

  updateSDWebUI: (patch) =>
    set((state) => {
      const next = {
        ...state.config,
        sdWebui: { ...state.config.sdWebui, ...patch },
      };
      persistConfig(next);
      return { config: next };
    }),

  replaceConfig: (next) => {
    persistConfig(next);
    set({ config: next });
  },

  resetDefaults: () => {
    persistConfig(DEFAULT_PROVIDERS_CONFIG);
    set({ config: DEFAULT_PROVIDERS_CONFIG });
  },
}));
