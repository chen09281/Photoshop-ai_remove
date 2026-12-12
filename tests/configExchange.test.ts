import { describe, expect, it } from 'vitest';
import { DEFAULT_PROVIDERS_CONFIG } from '../src/store/useConfigStore';
import {
  PLUGIN_CONFIG_SCHEMA,
  normalizeClipboardConfig,
  parseAndMergePluginConfig,
  serializePluginConfig,
} from '../src/utils/configExchange';

describe('configExchange', () => {
  it('accepts the three-line connection info copied by desktop apps', () => {
    const text = 'Base URL: http://localhost:1234\r\nAPI Key: key-123\r\nModel ID: sdxl-inpaint';
    const { merged } = parseAndMergePluginConfig(normalizeClipboardConfig(text), DEFAULT_PROVIDERS_CONFIG);
    expect(merged.activeProvider).toBe('localgen-studio');
    expect(merged.localgenStudio).toMatchObject({
      baseUrl: 'http://localhost:1234', apiKey: 'key-123', model: 'sdxl-inpaint',
    });
  });

  it('serializes and restores config bundle round-trip', () => {
    const custom = {
      ...DEFAULT_PROVIDERS_CONFIG,
      activeProvider: 'openai-image' as const,
      localgenStudio: { ...DEFAULT_PROVIDERS_CONFIG.localgenStudio, quality: 'high' as const },
      openaiImage: {
        ...DEFAULT_PROVIDERS_CONFIG.openaiImage,
        baseUrl: 'https://example-relay.test/v1',
        apiKey: 'sk-test-openai-key',
        model: 'gpt-image-2',
      },
    };
    const jsonText = serializePluginConfig(custom, { includeApiKeys: true });
    const parsed = JSON.parse(jsonText);
    expect(parsed.schema).toBe(PLUGIN_CONFIG_SCHEMA);
    expect(parsed.config.openaiImage.model).toBe('gpt-image-2');

    const { merged } = parseAndMergePluginConfig(jsonText, DEFAULT_PROVIDERS_CONFIG);
    expect(merged.activeProvider).toBe('openai-image');
    expect(merged.localgenStudio.quality).toBe('high');
    expect(merged.openaiImage.baseUrl).toBe('https://example-relay.test/v1');
    expect(merged.openaiImage.apiKey).toBe('sk-test-openai-key');
    expect(merged.openaiImage.model).toBe('gpt-image-2');
  });

  it('preserves existing apiKey when incoming bundle leaves apiKey blank', () => {
    const current = {
      ...DEFAULT_PROVIDERS_CONFIG,
      openaiImage: {
        ...DEFAULT_PROVIDERS_CONFIG.openaiImage,
        baseUrl: 'https://my-old-relay.test',
        apiKey: 'sk-keep-my-existing-key',
        model: 'gpt-image-2',
      },
    };
    const incomingJson = JSON.stringify({
      schema: PLUGIN_CONFIG_SCHEMA,
      config: {
        localgenStudio: {
          baseUrl: 'http://127.0.0.1:8788',
          apiKey: 'sk-localgen-m4',
          model: 'realvisxl-inpaint',
        },
        openaiImage: {
          baseUrl: 'https://my-old-relay.test',
          apiKey: '',
          model: 'gpt-image-2',
        },
      },
    });

    const { merged } = parseAndMergePluginConfig(incomingJson, current);
    expect(merged.openaiImage.apiKey).toBe('sk-keep-my-existing-key');
    expect(merged.localgenStudio.model).toBe('realvisxl-inpaint');
  });

  it('throws friendly error on invalid JSON', () => {
    expect(() => parseAndMergePluginConfig('{not-json', DEFAULT_PROVIDERS_CONFIG)).toThrow(
      '不是有效的 JSON'
    );
  });

  it('restores full ComfyUI custom workflow/steps and SD WebUI checkpoint on import', () => {
    const custom = {
      ...DEFAULT_PROVIDERS_CONFIG,
      comfyui: {
        ...DEFAULT_PROVIDERS_CONFIG.comfyui,
        workflowPreset: 'custom' as const,
        customWorkflowJson: '{"1":{"class_type":"KSampler"}}',
        steps: 37,
        cfg: 6.5,
      },
      sdWebui: {
        ...DEFAULT_PROVIDERS_CONFIG.sdWebui,
        checkpoint: 'realvisxlV40.safetensors',
        steps: 30,
        maskBlur: 12,
      },
    };
    const jsonText = serializePluginConfig(custom, { includeApiKeys: true });
    const { merged } = parseAndMergePluginConfig(jsonText, DEFAULT_PROVIDERS_CONFIG);
    expect(merged.comfyui.workflowPreset).toBe('custom');
    expect(merged.comfyui.customWorkflowJson).toBe('{"1":{"class_type":"KSampler"}}');
    expect(merged.comfyui.steps).toBe(37);
    expect(merged.sdWebui.checkpoint).toBe('realvisxlV40.safetensors');
    expect(merged.sdWebui.steps).toBe(30);
    expect(merged.sdWebui.maskBlur).toBe(12);
  });

  it('preserves remote LocalGen Studio URL when desktop app reports 127.0.0.1', () => {
    const remoteCurrent = {
      ...DEFAULT_PROVIDERS_CONFIG,
      localgenStudio: {
        ...DEFAULT_PROVIDERS_CONFIG.localgenStudio,
        baseUrl: 'http://192.168.1.50:8788',
      },
    };
    const incoming = JSON.stringify({
      schema: PLUGIN_CONFIG_SCHEMA,
      config: {
        localgenStudio: {
          baseUrl: 'http://127.0.0.1:8788',
          apiKey: 'sk-localgen-m4',
          model: 'realvisxl-inpaint',
        },
      },
    });

    const { merged } = parseAndMergePluginConfig(incoming, remoteCurrent, {
      syncedFromUrl: 'http://192.168.1.50:8788',
    });
    expect(merged.localgenStudio.baseUrl).toBe('http://192.168.1.50:8788');
    expect(merged.localgenStudio.model).toBe('realvisxl-inpaint');
  });

  it('redacts sensitive custom headers when exporting without API keys', () => {
    const withSecretHeaders = {
      ...DEFAULT_PROVIDERS_CONFIG,
      openaiImage: {
        ...DEFAULT_PROVIDERS_CONFIG.openaiImage,
        apiKey: 'sk-secret-123',
        customHeadersJson: '{"Authorization":"Bearer sk-hdr","x-api-key":"abc","X-Custom-Tag":"keep"}',
      },
    };
    const redactedText = serializePluginConfig(withSecretHeaders, { includeApiKeys: false });
    const parsed = JSON.parse(redactedText);
    expect(parsed.config.openaiImage.apiKey).toBe('');
    expect(parsed.config.openaiImage.customHeadersJson).not.toContain('sk-hdr');
    expect(parsed.config.openaiImage.customHeadersJson).not.toContain('x-api-key');
    expect(parsed.config.openaiImage.customHeadersJson).toContain('X-Custom-Tag');
  });

  it('allows switching back to 127.0.0.1 when manually importing a local config file', () => {
    const remoteCurrent = {
      ...DEFAULT_PROVIDERS_CONFIG,
      localgenStudio: {
        ...DEFAULT_PROVIDERS_CONFIG.localgenStudio,
        baseUrl: 'http://192.168.1.50:8788',
      },
    };
    const manualLocalJson = JSON.stringify({
      schema: PLUGIN_CONFIG_SCHEMA,
      config: {
        localgenStudio: {
          baseUrl: 'http://127.0.0.1:8788',
          apiKey: 'sk-localgen-m4',
          model: 'lama-cleaner',
        },
      },
    });

    // 未传 syncedFromUrl（手动导入文件/粘贴配置码），应允许切回本机 127.0.0.1
    const { merged } = parseAndMergePluginConfig(manualLocalJson, remoteCurrent);
    expect(merged.localgenStudio.baseUrl).toBe('http://127.0.0.1:8788');
  });
});
