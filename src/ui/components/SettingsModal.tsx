import React, { useRef, useState } from 'react';
import { readClipboardText } from '../../ps/clipboard';
import { pickJsonFile, saveJsonFile } from '../../ps/filePicker';
import { normalizeBaseUrl } from '../../providers/utils';
import { createProvider } from '../../providers/registry';
import { useConfigStore } from '../../store/useConfigStore';
import type { AllProvidersConfig, ProviderHealthResult, ProviderKind } from '../../types/provider';
import { normalizeClipboardConfig, parseAndMergePluginConfig, serializePluginConfig } from '../../utils/configExchange';

interface SettingsModalProps {
  onClose: () => void;
}

function formatKeyPreview(raw: string): string {
  const clean = raw.replace(/\s+/g, '');
  if (!clean) return '未填写';
  if (clean.length <= 12) return `已读取 (${clean.length}位)`;
  return `${clean.slice(0, 7)}...${clean.slice(-4)} (${clean.length}位)`;
}

/**
 * 独立全页「引擎与 API 配置」视图：
 * - 长字段（API Key / Base URL / 自定义 Headers）采用多行 <textarea>，彻底规避 UXP 单行 <input> 45字符截断限制
 * - 提供一键「粘贴」按钮（读取 UXP 原生剪贴板）、脱敏摘要与显隐切换
 */
export const SettingsModal: React.FC<SettingsModalProps> = ({ onClose }) => {
  const storedConfig = useConfigStore((s) => s.config);
  const replaceConfig = useConfigStore((s) => s.replaceConfig);
  const resetDefaults = useConfigStore((s) => s.resetDefaults);

  const [draft, setDraft] = useState<AllProvidersConfig>(() =>
    JSON.parse(JSON.stringify(storedConfig))
  );
  const [tab, setTab] = useState<'cloud' | 'local'>('cloud');
  const [testing, setTesting] = useState<ProviderKind | null>(null);
  const [editingNanoKey, setEditingNanoKey] = useState(!storedConfig.nanoBanana.apiKey);
  const [editingOpenAIKey, setEditingOpenAIKey] = useState(!storedConfig.openaiImage.apiKey);
  const [editingLocalGenKey, setEditingLocalGenKey] = useState(false);
  const [healthMap, setHealthMap] = useState<Partial<Record<ProviderKind, ProviderHealthResult>>>(
    {}
  );
  const [sdModels, setSdModels] = useState<string[]>([]);
  const [cloudModelsMap, setCloudModelsMap] = useState<
    Partial<Record<'nano-banana' | 'openai-image' | 'localgen-studio', string[]>>
  >({});
  const [syncingApp, setSyncingApp] = useState(false);
  const [exchangeMsg, setExchangeMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const nanoBaseUrlRef = useRef<HTMLTextAreaElement | null>(null);
  const nanoModelRef = useRef<HTMLInputElement | null>(null);
  const nanoKeyRef = useRef<HTMLTextAreaElement | null>(null);

  const openaiBaseUrlRef = useRef<HTMLTextAreaElement | null>(null);
  const openaiModelRef = useRef<HTMLInputElement | null>(null);
  const openaiKeyRef = useRef<HTMLTextAreaElement | null>(null);
  const openaiHeadersRef = useRef<HTMLTextAreaElement | null>(null);

  const localgenBaseUrlRef = useRef<HTMLTextAreaElement | null>(null);
  const localgenModelRef = useRef<HTMLInputElement | null>(null);
  const localgenKeyRef = useRef<HTMLTextAreaElement | null>(null);

  const comfyBaseUrlRef = useRef<HTMLTextAreaElement | null>(null);
  const sdBaseUrlRef = useRef<HTMLTextAreaElement | null>(null);

  const collectLatestDraft = (): AllProvidersConfig => {
    const latest: AllProvidersConfig = JSON.parse(JSON.stringify(draft));
    if (nanoBaseUrlRef.current)
      latest.nanoBanana.baseUrl = nanoBaseUrlRef.current.value.replace(/\s+/g, '');
    if (nanoModelRef.current) latest.nanoBanana.model = nanoModelRef.current.value.trim();
    if (nanoKeyRef.current) latest.nanoBanana.apiKey = nanoKeyRef.current.value.replace(/\s+/g, '');

    if (openaiBaseUrlRef.current)
      latest.openaiImage.baseUrl = openaiBaseUrlRef.current.value.replace(/\s+/g, '');
    if (openaiModelRef.current) latest.openaiImage.model = openaiModelRef.current.value.trim();
    if (openaiKeyRef.current)
      latest.openaiImage.apiKey = openaiKeyRef.current.value.replace(/\s+/g, '');
    if (openaiHeadersRef.current)
      latest.openaiImage.customHeadersJson = openaiHeadersRef.current.value.trim();

    if (localgenBaseUrlRef.current)
      latest.localgenStudio.baseUrl = localgenBaseUrlRef.current.value.replace(/\s+/g, '');
    if (localgenModelRef.current)
      latest.localgenStudio.model = localgenModelRef.current.value.trim();
    if (localgenKeyRef.current)
      latest.localgenStudio.apiKey = localgenKeyRef.current.value.replace(/\s+/g, '');

    if (comfyBaseUrlRef.current)
      latest.comfyui.baseUrl = comfyBaseUrlRef.current.value.replace(/\s+/g, '');
    if (sdBaseUrlRef.current)
      latest.sdWebui.baseUrl = sdBaseUrlRef.current.value.replace(/\s+/g, '');

    return latest;
  };

  const handlePasteKey = async (target: 'nano-banana' | 'openai-image') => {
    try {
      const text = (await readClipboardText()).replace(/\s+/g, '');
      if (!text) {
        setHealthMap((prev) => ({ ...prev, [target]: { ok: false, message: '剪贴板为空' } }));
        return;
      }
      if (target === 'nano-banana') {
        setDraft((p) => ({ ...p, nanoBanana: { ...p.nanoBanana, apiKey: text } }));
        if (nanoKeyRef.current) nanoKeyRef.current.value = text;
        setEditingNanoKey(false);
      } else {
        setDraft((p) => ({ ...p, openaiImage: { ...p.openaiImage, apiKey: text } }));
        if (openaiKeyRef.current) openaiKeyRef.current.value = text;
        setEditingOpenAIKey(false);
      }
      setHealthMap((prev) => ({
        ...prev,
        [target]: { ok: true, message: `已从剪贴板完整粘贴 Key: ${formatKeyPreview(text)}` },
      }));
    } catch (err) {
      setHealthMap((prev) => ({
        ...prev,
        [target]: {
          ok: false,
          message: err instanceof Error ? err.message : '读取剪贴板失败，请点「编辑」后按 Command+V 粘贴',
        },
      }));
    }
  };

  const handleTest = async (kind: ProviderKind) => {
    if (testing) return;
    const latest = collectLatestDraft();
    setDraft(latest);
    setTesting(kind);
    try {
      const provider = createProvider(kind, latest);
      const res = await provider.testConnection();
      setHealthMap((prev) => ({ ...prev, [kind]: res }));
      if (res.availableModels?.length) {
        if (kind === 'sd-webui') {
          setSdModels(res.availableModels);
          if (!latest.sdWebui.checkpoint) {
            setDraft((prev) => ({
              ...prev,
              sdWebui: { ...prev.sdWebui, checkpoint: res.availableModels![0] },
            }));
          }
        } else if (
          kind === 'nano-banana' ||
          kind === 'openai-image' ||
          kind === 'localgen-studio'
        ) {
          setCloudModelsMap((prev) => ({ ...prev, [kind]: res.availableModels! }));
        }
      }
    } finally {
      setTesting(null);
    }
  };

  /** 一键探测本机 LocalGen Studio.app (默认 http://127.0.0.1:8788)，自动识别配置与模型 */
  const handleAutoDetectLocalGenApp = async () => {
    if (testing) return;
    setTesting('localgen-studio');
    try {
      const latest = collectLatestDraft();
      const candidateBase = normalizeBaseUrl(latest.localgenStudio.baseUrl || 'http://127.0.0.1:8788');
      const candidateKey = latest.localgenStudio.apiKey || 'sk-localgen-m4';

      let detectedActiveModel = '';
      let memInfo = '';
      try {
        const hRes = await fetch(`${candidateBase}/health`);
        if (hRes.ok) {
          const hJson = (await hRes.json()) as {
            active_model?: string;
            memory_used_gb?: number;
            memory_total_gb?: number;
          };
          if (hJson.active_model) detectedActiveModel = hJson.active_model.trim();
          if (hJson.memory_used_gb && hJson.memory_total_gb) {
            memInfo = ` · 内存 ${hJson.memory_used_gb}/${hJson.memory_total_gb} GB`;
          }
        }
      } catch {
        // 继续通过 provider.testConnection 给出标准诊断
      }

      const resolvedModel = detectedActiveModel || latest.localgenStudio.model || 'lama-cleaner';
      const nextDraft: AllProvidersConfig = {
        ...latest,
        localgenStudio: {
          ...latest.localgenStudio,
          baseUrl: candidateBase,
          apiKey: candidateKey,
          model: resolvedModel,
        },
      };
      setDraft(nextDraft);
      if (localgenBaseUrlRef.current) localgenBaseUrlRef.current.value = candidateBase;
      if (localgenKeyRef.current) localgenKeyRef.current.value = candidateKey;
      if (localgenModelRef.current) localgenModelRef.current.value = resolvedModel;

      const provider = createProvider('localgen-studio', nextDraft);
      const res = await provider.testConnection();
      if (res.ok) {
        if (res.availableModels?.length) {
          setCloudModelsMap((prev) => ({ ...prev, 'localgen-studio': res.availableModels! }));
        }
        setHealthMap((prev) => ({
          ...prev,
          'localgen-studio': {
            ...res,
            message: `已识别本机 LocalGen Studio (${resolvedModel}${memInfo})`,
          },
        }));
      } else {
        setHealthMap((prev) => ({ ...prev, 'localgen-studio': res }));
      }
    } finally {
      setTesting(null);
    }
  };

  const handleImportWorkflow = async () => {
    try {
      const picked = await pickJsonFile();
      if (!picked) return;
      JSON.parse(picked.text);
      setDraft((prev) => ({
        ...prev,
        comfyui: {
          ...prev.comfyui,
          workflowPreset: 'custom',
          customWorkflowJson: picked.text,
        },
      }));
      setHealthMap((prev) => ({
        ...prev,
        comfyui: { ok: true, message: `已导入 ${picked.name} (${picked.text.length} 字符)` },
      }));
    } catch {
      setHealthMap((prev) => ({
        ...prev,
        comfyui: { ok: false, message: '导入失败：文件不是有效的 JSON 格式' },
      }));
    }
  };

  const handleSave = () => {
    const latest = collectLatestDraft();
    replaceConfig(latest);
    onClose();
  };

  const handleReset = () => {
    resetDefaults();
    setDraft(JSON.parse(JSON.stringify(useConfigStore.getState().config)));
    setHealthMap({});
    setCloudModelsMap({});
    setEditingNanoKey(true);
    setEditingOpenAIKey(true);
  };

  const handleSwitchTab = (nextTab: 'cloud' | 'local') => {
    setDraft(collectLatestDraft());
    setTab(nextTab);
  };

  const applyMergedConfig = (next: AllProvidersConfig, summary: string) => {
    setDraft(next);
    replaceConfig(next);
    if (nanoBaseUrlRef.current) nanoBaseUrlRef.current.value = next.nanoBanana.baseUrl;
    if (nanoModelRef.current) nanoModelRef.current.value = next.nanoBanana.model;
    if (nanoKeyRef.current) nanoKeyRef.current.value = next.nanoBanana.apiKey;
    if (openaiBaseUrlRef.current) openaiBaseUrlRef.current.value = next.openaiImage.baseUrl;
    if (openaiModelRef.current) openaiModelRef.current.value = next.openaiImage.model;
    if (openaiKeyRef.current) openaiKeyRef.current.value = next.openaiImage.apiKey;
    if (openaiHeadersRef.current) openaiHeadersRef.current.value = next.openaiImage.customHeadersJson;
    if (localgenBaseUrlRef.current) localgenBaseUrlRef.current.value = next.localgenStudio.baseUrl;
    if (localgenModelRef.current) localgenModelRef.current.value = next.localgenStudio.model;
    if (localgenKeyRef.current) localgenKeyRef.current.value = next.localgenStudio.apiKey;
    if (comfyBaseUrlRef.current) comfyBaseUrlRef.current.value = next.comfyui.baseUrl;
    if (sdBaseUrlRef.current) sdBaseUrlRef.current.value = next.sdWebui.baseUrl;
    setEditingNanoKey(!next.nanoBanana.apiKey);
    setEditingOpenAIKey(!next.openaiImage.apiKey);
    setExchangeMsg({ ok: true, text: summary });
  };

  const handleSyncFromDesktopApp = async () => {
    const latest = collectLatestDraft();
    const base = normalizeBaseUrl(latest.localgenStudio.baseUrl || 'http://127.0.0.1:8788');
    const key = (latest.localgenStudio.apiKey || 'sk-localgen-m4').trim();
    setSyncingApp(true);
    setExchangeMsg(null);
    try {
      const headers: Record<string, string> = {};
      if (key) headers.Authorization = `Bearer ${key}`;
      const res = await fetch(`${base}/v1/ps-plugin/config`, { method: 'GET', headers });
      if (!res.ok) {
        if (res.status === 403) {
          throw new Error(
            '桌面端已禁止通过局域网/隧道远程同步云端密钥，请在桌面端点击「一键导出插件配置」后再在此处「导入 JSON」'
          );
        }
        const body = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}${body ? ` · ${body.slice(0, 80)}` : ''}`);
      }
      const rawText = await res.text();
      const { merged, summary } = parseAndMergePluginConfig(rawText, latest, {
        syncedFromUrl: base,
      });
      applyMergedConfig(merged, `已从桌面 App 同步：${summary}`);
    } catch (err) {
      setExchangeMsg({
        ok: false,
        text: `同步失败（请确认 LocalGen Studio 桌面端已启动）：${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setSyncingApp(false);
    }
  };

  const handleImportConfigFile = async () => {
    setExchangeMsg(null);
    try {
      const picked = await pickJsonFile();
      if (!picked) return;
      const latest = collectLatestDraft();
      const { merged, summary } = parseAndMergePluginConfig(picked.text, latest);
      applyMergedConfig(merged, `已导入 ${picked.name}：${summary}`);
    } catch (err) {
      setExchangeMsg({
        ok: false,
        text: err instanceof Error ? err.message : '导入 JSON 配置失败',
      });
    }
  };

  const handleImportConfigClipboard = async () => {
    setExchangeMsg(null);
    try {
      const text = (await readClipboardText()).trim();
      if (!text) {
        setExchangeMsg({ ok: false, text: '剪贴板为空，请先在 LocalGen Studio 点击「复制插件配置」' });
        return;
      }
      const latest = collectLatestDraft();
      const { merged, summary } = parseAndMergePluginConfig(normalizeClipboardConfig(text), latest);
      applyMergedConfig(merged, `已从剪贴板导入：${summary}`);
    } catch (err) {
      setExchangeMsg({
        ok: false,
        text: err instanceof Error ? err.message : '剪贴板内容不是有效的插件配置 JSON',
      });
    }
  };

  const handleExportConfigFile = async () => {
    setExchangeMsg(null);
    try {
      const latest = collectLatestDraft();
      const jsonText = serializePluginConfig(latest, { includeApiKeys: true });
      const savedName = await saveJsonFile('ps-ai-genfill-config.json', jsonText);
      if (savedName) {
        setExchangeMsg({ ok: true, text: `已导出配置到 ${savedName}` });
      }
    } catch (err) {
      setExchangeMsg({
        ok: false,
        text: err instanceof Error ? err.message : '导出配置失败',
      });
    }
  };

  return (
    <div className="settings-shell">
      {/* 顶部返回栏 */}
      <header className="top-header">
        <div className="brand-title">
          <div role="button" tabIndex={0} className="uxp-btn uxp-btn-sm mr-8" onClick={onClose}>
            ← 返回
          </div>
          <span>引擎与 API 配置</span>
        </div>
      </header>

      {/* 云端 / 本地 分段切换 */}
      <div className="settings-tabs">
        <div
          role="button"
          tabIndex={0}
          className={`settings-tab mr-6 ${tab === 'cloud' ? 'active' : ''}`}
          onClick={() => handleSwitchTab('cloud')}
        >
          云端 API
        </div>
        <div
          role="button"
          tabIndex={0}
          className={`settings-tab ${tab === 'local' ? 'active' : ''}`}
          onClick={() => handleSwitchTab('local')}
        >
          本地引擎 (ComfyUI / WebUI)
        </div>
      </div>

      {/* 配置内容区 */}
      <div className="panel-body">
        {/* 快捷配置同步与导入导出卡片 */}
        <div className="card" style={{ marginBottom: 10 }}>
          <div className="section-header" style={{ marginBottom: 6 }}>
            <span style={{ color: '#f0f0f0' }}>快捷配置同步（LocalGen Studio）</span>
          </div>
          <div className="row-auto" style={{ flexWrap: 'wrap', gap: 6 }}>
            <div
              role="button"
              tabIndex={0}
              className={`uxp-btn uxp-btn-sm ${syncingApp ? 'disabled' : ''}`}
              style={{ background: '#1f6feb', borderColor: '#388bfd', color: '#ffffff' }}
              onClick={() => void handleSyncFromDesktopApp()}
            >
              {syncingApp ? '同步中...' : '从 App 一键同步'}
            </div>
            <div
              role="button"
              tabIndex={0}
              className="uxp-btn uxp-btn-sm"
              onClick={() => void handleImportConfigFile()}
            >
              导入 JSON
            </div>
            <div
              role="button"
              tabIndex={0}
              className="uxp-btn uxp-btn-sm"
              onClick={() => void handleImportConfigClipboard()}
            >
              粘贴配置码
            </div>
            <div
              role="button"
              tabIndex={0}
              className="uxp-btn uxp-btn-sm"
              onClick={() => void handleExportConfigFile()}
            >
              导出 JSON
            </div>
          </div>
          {exchangeMsg && (
            <div className={`health-msg ${exchangeMsg.ok ? 'ok' : 'fail'}`} style={{ marginTop: 6 }}>
              {exchangeMsg.text}
            </div>
          )}
        </div>

        {tab === 'cloud' ? (
          <>
            {/* Nano Banana 卡片 */}
            <div className="card">
              <div className="section-header">
                <span style={{ color: '#f0f0f0' }}>Nano Banana (Gemini Image)</span>
                <div
                  role="button"
                  tabIndex={0}
                  className={`uxp-btn uxp-btn-sm ${testing === 'nano-banana' ? 'disabled' : ''}`}
                  onClick={() => void handleTest('nano-banana')}
                >
                  {testing === 'nano-banana' ? '获取中...' : '获取模型'}
                </div>
              </div>

              <div className="field-group">
                <div className="field-label">协议模式</div>
                <select
                  className="uxp-select"
                  value={draft.nanoBanana.protocol}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      nanoBanana: {
                        ...p.nanoBanana,
                        protocol: e.target.value as
                          | 'gemini-native'
                          | 'evolink-async'
                          | 'openai-chat-compat',
                      },
                    }))
                  }
                >
                  <option value="gemini-native">Google Gemini 原生协议</option>
                  <option value="evolink-async">EvoLink / 异步图像接口 (/v1/images/generations)</option>
                  <option value="openai-chat-compat">第三方中转 (OpenAI Chat 格式)</option>
                </select>
              </div>

              <div className="field-group">
                <div className="field-label">模型名称 (Model ID)</div>
                <input
                  ref={nanoModelRef}
                  type="text"
                  className="uxp-input"
                  value={draft.nanoBanana.model}
                  placeholder="gemini-nano-banana-3 / gemini-2.5-flash-image"
                  onInput={(e) => {
                    const val = (e.target as HTMLInputElement).value;
                    setDraft((p) => ({ ...p, nanoBanana: { ...p.nanoBanana, model: val } }));
                  }}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      nanoBanana: { ...p.nanoBanana, model: e.target.value },
                    }))
                  }
                />
              </div>

              {cloudModelsMap['nano-banana'] && cloudModelsMap['nano-banana'].length > 0 && (
                <div className="field-group">
                  <div className="field-label">
                    当前 API 可用模型（共 {cloudModelsMap['nano-banana'].length} 个，图像模型置顶）
                  </div>
                  <select
                    className="uxp-select"
                    value={
                      cloudModelsMap['nano-banana'].includes(draft.nanoBanana.model)
                        ? draft.nanoBanana.model
                        : ''
                    }
                    onChange={(e) => {
                      if (!e.target.value) return;
                      setDraft((p) => ({
                        ...p,
                        nanoBanana: { ...p.nanoBanana, model: e.target.value },
                      }));
                    }}
                  >
                    <option value="">— 选择一个可用模型 —</option>
                    {cloudModelsMap['nano-banana'].map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="field-group">
                <div className="field-label">Base URL（官方或自定义中转地址）</div>
                <textarea
                  ref={nanoBaseUrlRef}
                  className="uxp-textarea-sm"
                  value={draft.nanoBanana.baseUrl}
                  placeholder="https://generativelanguage.googleapis.com"
                  onInput={(e) => {
                    const val = (e.target as HTMLTextAreaElement).value;
                    setDraft((p) => ({ ...p, nanoBanana: { ...p.nanoBanana, baseUrl: val } }));
                  }}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      nanoBanana: { ...p.nanoBanana, baseUrl: e.target.value },
                    }))
                  }
                />
              </div>

              <div className="field-group" style={{ marginBottom: 4 }}>
                <div className="section-header" style={{ marginBottom: 4 }}>
                  <span className="field-label" style={{ marginBottom: 0 }}>
                    API Key · <span style={{ color: '#8c8c8c' }}>{formatKeyPreview(draft.nanoBanana.apiKey)}</span>
                  </span>
                  <div className="row-auto">
                    <div
                      role="button"
                      tabIndex={0}
                      className="link-btn mr-4"
                      style={{ color: '#58a6ff' }}
                      onClick={() => void handlePasteKey('nano-banana')}
                    >
                      粘贴
                    </div>
                    <div
                      role="button"
                      tabIndex={0}
                      className="link-btn mr-4"
                      onClick={() => setEditingNanoKey((v) => !v)}
                    >
                      {editingNanoKey ? '隐藏' : '编辑'}
                    </div>
                    {draft.nanoBanana.apiKey && (
                      <div
                        role="button"
                        tabIndex={0}
                        className="link-btn"
                        onClick={() => {
                          setDraft((p) => ({ ...p, nanoBanana: { ...p.nanoBanana, apiKey: '' } }));
                          setEditingNanoKey(true);
                        }}
                      >
                        清空
                      </div>
                    )}
                  </div>
                </div>

                {editingNanoKey ? (
                  <textarea
                    ref={nanoKeyRef}
                    className="uxp-textarea-key"
                    value={draft.nanoBanana.apiKey}
                    placeholder="支持任意长度 API Key，可直接 Command+V 粘贴或点右上角「粘贴」"
                    onInput={(e) => {
                      const val = (e.target as HTMLTextAreaElement).value;
                      setDraft((p) => ({ ...p, nanoBanana: { ...p.nanoBanana, apiKey: val } }));
                    }}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        nanoBanana: { ...p.nanoBanana, apiKey: e.target.value },
                      }))
                    }
                  />
                ) : (
                  <div className="key-masked-box">
                    <span>{formatKeyPreview(draft.nanoBanana.apiKey)}</span>
                  </div>
                )}
              </div>

              {healthMap['nano-banana'] && (
                <div className={`health-msg ${healthMap['nano-banana'].ok ? 'ok' : 'fail'}`}>
                  {healthMap['nano-banana'].message}
                </div>
              )}
            </div>

            {/* Image2 / OpenAI 兼容卡片 */}
            <div className="card">
              <div className="section-header">
                <span style={{ color: '#f0f0f0' }}>Image2 / OpenAI Images 兼容</span>
                <div
                  role="button"
                  tabIndex={0}
                  className={`uxp-btn uxp-btn-sm ${testing === 'openai-image' ? 'disabled' : ''}`}
                  onClick={() => void handleTest('openai-image')}
                >
                  {testing === 'openai-image' ? '获取中...' : '获取模型'}
                </div>
              </div>

              <div className="field-group">
                <div className="field-label">Base URL</div>
                <textarea
                  ref={openaiBaseUrlRef}
                  className="uxp-textarea-sm"
                  value={draft.openaiImage.baseUrl}
                  placeholder="https://totokens.cc 或 https://api.openai.com"
                  onInput={(e) => {
                    const val = (e.target as HTMLTextAreaElement).value;
                    setDraft((p) => ({ ...p, openaiImage: { ...p.openaiImage, baseUrl: val } }));
                  }}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      openaiImage: { ...p.openaiImage, baseUrl: e.target.value },
                    }))
                  }
                />
              </div>

              <div className="row mb-8">
                <div className="flex-1 mr-8">
                  <div className="field-label">模型名称 (Model ID)</div>
                  <input
                    ref={openaiModelRef}
                    type="text"
                    className="uxp-input"
                    value={draft.openaiImage.model}
                    placeholder="gpt-image-2 / gpt-image-1"
                    onInput={(e) => {
                      const val = (e.target as HTMLInputElement).value;
                      setDraft((p) => ({ ...p, openaiImage: { ...p.openaiImage, model: val } }));
                    }}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        openaiImage: { ...p.openaiImage, model: e.target.value },
                      }))
                    }
                  />
                </div>
                <div className="flex-1">
                  <div className="field-label">生成质量</div>
                  <select
                    className="uxp-select"
                    value={draft.openaiImage.quality}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        openaiImage: {
                          ...p.openaiImage,
                          quality: e.target.value as 'auto' | 'low' | 'medium' | 'high',
                        },
                      }))
                    }
                  >
                    <option value="auto">自动 (auto)</option>
                    <option value="low">快速 (low)</option>
                    <option value="medium">标准 (medium)</option>
                    <option value="high">高清 (high)</option>
                  </select>
                </div>
              </div>

              {cloudModelsMap['openai-image'] && cloudModelsMap['openai-image'].length > 0 && (
                <div className="field-group">
                  <div className="field-label">
                    当前 API 可用模型（共 {cloudModelsMap['openai-image'].length} 个，图像模型置顶）
                  </div>
                  <select
                    className="uxp-select"
                    value={
                      cloudModelsMap['openai-image'].includes(draft.openaiImage.model)
                        ? draft.openaiImage.model
                        : ''
                    }
                    onChange={(e) => {
                      if (!e.target.value) return;
                      setDraft((p) => ({
                        ...p,
                        openaiImage: { ...p.openaiImage, model: e.target.value },
                      }));
                    }}
                  >
                    <option value="">— 选择一个可用模型 —</option>
                    {cloudModelsMap['openai-image'].map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="field-group">
                <div className="section-header" style={{ marginBottom: 4 }}>
                  <span className="field-label" style={{ marginBottom: 0 }}>
                    API Key · <span style={{ color: '#8c8c8c' }}>{formatKeyPreview(draft.openaiImage.apiKey)}</span>
                  </span>
                  <div className="row-auto">
                    <div
                      role="button"
                      tabIndex={0}
                      className="link-btn mr-4"
                      style={{ color: '#58a6ff' }}
                      onClick={() => void handlePasteKey('openai-image')}
                    >
                      粘贴
                    </div>
                    <div
                      role="button"
                      tabIndex={0}
                      className="link-btn mr-4"
                      onClick={() => setEditingOpenAIKey((v) => !v)}
                    >
                      {editingOpenAIKey ? '隐藏' : '编辑'}
                    </div>
                    {draft.openaiImage.apiKey && (
                      <div
                        role="button"
                        tabIndex={0}
                        className="link-btn"
                        onClick={() => {
                          setDraft((p) => ({
                            ...p,
                            openaiImage: { ...p.openaiImage, apiKey: '' },
                          }));
                          setEditingOpenAIKey(true);
                        }}
                      >
                        清空
                      </div>
                    )}
                  </div>
                </div>

                {editingOpenAIKey ? (
                  <textarea
                    ref={openaiKeyRef}
                    className="uxp-textarea-key"
                    value={draft.openaiImage.apiKey}
                    placeholder="支持任意长度 API Key，可直接 Command+V 粘贴或点右上角「粘贴」"
                    onInput={(e) => {
                      const val = (e.target as HTMLTextAreaElement).value;
                      setDraft((p) => ({ ...p, openaiImage: { ...p.openaiImage, apiKey: val } }));
                    }}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        openaiImage: { ...p.openaiImage, apiKey: e.target.value },
                      }))
                    }
                  />
                ) : (
                  <div className="key-masked-box">
                    <span>{formatKeyPreview(draft.openaiImage.apiKey)}</span>
                  </div>
                )}
              </div>

              <div className="field-group" style={{ marginBottom: 4 }}>
                <div className="field-label">自定义请求头 JSON（可选）</div>
                <textarea
                  ref={openaiHeadersRef}
                  className="uxp-textarea-sm"
                  value={draft.openaiImage.customHeadersJson}
                  placeholder='{"X-Custom-Header": "value"}'
                  onInput={(e) => {
                    const val = (e.target as HTMLTextAreaElement).value;
                    setDraft((p) => ({
                      ...p,
                      openaiImage: { ...p.openaiImage, customHeadersJson: val },
                    }));
                  }}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      openaiImage: { ...p.openaiImage, customHeadersJson: e.target.value },
                    }))
                  }
                />
              </div>

              {healthMap['openai-image'] && (
                <div className={`health-msg ${healthMap['openai-image'].ok ? 'ok' : 'fail'}`}>
                  {healthMap['openai-image'].message}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {/* LocalGen Studio (Mac / Windows 本地 App) 独立卡片 */}
            <div className="card">
              <div className="section-header">
                <span style={{ color: '#f0f0f0' }}>LocalGen Studio (本地桌面 App)</span>
                <div
                  role="button"
                  tabIndex={0}
                  className={`uxp-btn uxp-btn-sm ${testing === 'localgen-studio' ? 'disabled' : ''}`}
                  style={{ borderColor: '#1473e6', color: '#79b8ff' }}
                  onClick={() => void handleAutoDetectLocalGenApp()}
                >
                  {testing === 'localgen-studio' ? '识别中...' : '一键识别本机 App'}
                </div>
              </div>

              <div className="field-group">
                <div className="field-label">Base URL</div>
                <textarea
                  ref={localgenBaseUrlRef}
                  className="uxp-textarea-sm"
                  value={draft.localgenStudio.baseUrl}
                  placeholder="http://127.0.0.1:8788"
                  onInput={(e) => {
                    const val = (e.target as HTMLTextAreaElement).value;
                    setDraft((p) => ({
                      ...p,
                      localgenStudio: { ...p.localgenStudio, baseUrl: val },
                    }));
                  }}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      localgenStudio: { ...p.localgenStudio, baseUrl: e.target.value },
                    }))
                  }
                />
              </div>

              <div className="field-group">
                <div className="field-label">模型名称 (Model ID)</div>
                <input
                  ref={localgenModelRef}
                  type="text"
                  className="uxp-input"
                  value={draft.localgenStudio.model}
                  placeholder="lama-cleaner"
                  onInput={(e) => {
                    const val = (e.target as HTMLInputElement).value;
                    setDraft((p) => ({
                      ...p,
                      localgenStudio: { ...p.localgenStudio, model: val },
                    }));
                  }}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      localgenStudio: { ...p.localgenStudio, model: e.target.value },
                    }))
                  }
                />
              </div>

              {cloudModelsMap['localgen-studio'] &&
                cloudModelsMap['localgen-studio'].length > 0 && (
                  <div className="field-group">
                    <div className="field-label">
                      本机 App 可用模型（共 {cloudModelsMap['localgen-studio'].length} 个）
                    </div>
                    <select
                      className="uxp-select"
                      value={
                        cloudModelsMap['localgen-studio'].includes(draft.localgenStudio.model)
                          ? draft.localgenStudio.model
                          : ''
                      }
                      onChange={(e) => {
                        if (!e.target.value) return;
                        setDraft((p) => ({
                          ...p,
                          localgenStudio: { ...p.localgenStudio, model: e.target.value },
                        }));
                      }}
                    >
                      <option value="">— 选择一个本地模型 —</option>
                      {cloudModelsMap['localgen-studio'].map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

              <div className="field-group" style={{ marginBottom: 4 }}>
                <div className="section-header" style={{ marginBottom: 4 }}>
                  <span className="field-label" style={{ marginBottom: 0 }}>
                    API Key ·{' '}
                    <span style={{ color: '#8c8c8c' }}>
                      {formatKeyPreview(draft.localgenStudio.apiKey)}
                    </span>
                  </span>
                  <div className="row-auto">
                    <div
                      role="button"
                      tabIndex={0}
                      className="link-btn mr-4"
                      onClick={() => setEditingLocalGenKey((v) => !v)}
                    >
                      {editingLocalGenKey ? '隐藏' : '编辑'}
                    </div>
                    <div
                      role="button"
                      tabIndex={0}
                      className="link-btn"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          localgenStudio: {
                            ...p.localgenStudio,
                            baseUrl: 'http://127.0.0.1:8788',
                            apiKey: 'sk-localgen-m4',
                            model: 'lama-cleaner',
                          },
                        }))
                      }
                    >
                      恢复默认
                    </div>
                  </div>
                </div>

                {editingLocalGenKey ? (
                  <textarea
                    ref={localgenKeyRef}
                    className="uxp-textarea-sm"
                    value={draft.localgenStudio.apiKey}
                    placeholder="sk-localgen-m4"
                    onInput={(e) => {
                      const val = (e.target as HTMLTextAreaElement).value;
                      setDraft((p) => ({
                        ...p,
                        localgenStudio: { ...p.localgenStudio, apiKey: val },
                      }));
                    }}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        localgenStudio: { ...p.localgenStudio, apiKey: e.target.value },
                      }))
                    }
                  />
                ) : (
                  <div className="key-masked-box">
                    <span>{formatKeyPreview(draft.localgenStudio.apiKey)}</span>
                  </div>
                )}
              </div>

              {healthMap['localgen-studio'] && (
                <div className={`health-msg ${healthMap['localgen-studio'].ok ? 'ok' : 'fail'}`}>
                  {healthMap['localgen-studio'].message}
                </div>
              )}
            </div>

            {/* 本地 ComfyUI 卡片 */}
            <div className="card">
              <div className="section-header">
                <span style={{ color: '#f0f0f0' }}>本地 ComfyUI</span>
                <div
                  role="button"
                  tabIndex={0}
                  className={`uxp-btn uxp-btn-sm ${testing === 'comfyui' ? 'disabled' : ''}`}
                  onClick={() => void handleTest('comfyui')}
                >
                  {testing === 'comfyui' ? '检测中...' : '测试连接'}
                </div>
              </div>

              <div className="field-group">
                <div className="field-label">服务地址（支持本机或 Colab 隧道 URL）</div>
                <textarea
                  ref={comfyBaseUrlRef}
                  className="uxp-textarea-sm"
                  value={draft.comfyui.baseUrl}
                  placeholder="http://127.0.0.1:8188"
                  onInput={(e) => {
                    const val = (e.target as HTMLTextAreaElement).value;
                    setDraft((p) => ({ ...p, comfyui: { ...p.comfyui, baseUrl: val } }));
                  }}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      comfyui: { ...p.comfyui, baseUrl: e.target.value },
                    }))
                  }
                />
              </div>

              <div className="field-group">
                <div className="field-label">工作流模板</div>
                <select
                  className="uxp-select"
                  value={draft.comfyui.workflowPreset}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      comfyui: {
                        ...p.comfyui,
                        workflowPreset: e.target.value as
                          | 'flux-fill-inpaint'
                          | 'sdxl-inpaint'
                          | 'custom',
                      },
                    }))
                  }
                >
                  <option value="flux-fill-inpaint">内置：Flux Fill Inpaint</option>
                  <option value="sdxl-inpaint">内置：SDXL Inpaint</option>
                  <option value="custom">自定义导入 Workflow JSON</option>
                </select>
              </div>

              <div className="row mb-8">
                <div
                  role="button"
                  tabIndex={0}
                  className="uxp-btn uxp-btn-sm mr-8"
                  onClick={() => void handleImportWorkflow()}
                >
                  导入自定义 Workflow JSON
                </div>
                {draft.comfyui.customWorkflowJson && (
                  <span style={{ fontSize: 10, color: '#6ee7b7' }}>已加载自定义 JSON</span>
                )}
              </div>

              <div className="row mb-8">
                <div className="flex-1 mr-6">
                  <div className="field-label">原图节点</div>
                  <input
                    type="text"
                    className="uxp-input"
                    value={draft.comfyui.nodeMapping.imageNodeId}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        comfyui: {
                          ...p.comfyui,
                          nodeMapping: { ...p.comfyui.nodeMapping, imageNodeId: e.target.value },
                        },
                      }))
                    }
                  />
                </div>
                <div className="flex-1 mr-6">
                  <div className="field-label">蒙版节点</div>
                  <input
                    type="text"
                    className="uxp-input"
                    value={draft.comfyui.nodeMapping.maskNodeId}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        comfyui: {
                          ...p.comfyui,
                          nodeMapping: { ...p.comfyui.nodeMapping, maskNodeId: e.target.value },
                        },
                      }))
                    }
                  />
                </div>
                <div className="flex-1">
                  <div className="field-label">Prompt 节点</div>
                  <input
                    type="text"
                    className="uxp-input"
                    value={draft.comfyui.nodeMapping.positivePromptNodeId}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        comfyui: {
                          ...p.comfyui,
                          nodeMapping: {
                            ...p.comfyui.nodeMapping,
                            positivePromptNodeId: e.target.value,
                          },
                        },
                      }))
                    }
                  />
                </div>
              </div>

              <div className="row mb-6">
                <div className="flex-1 mr-6">
                  <div className="field-label">采样器节点</div>
                  <input
                    type="text"
                    className="uxp-input"
                    value={draft.comfyui.nodeMapping.samplerNodeId}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        comfyui: {
                          ...p.comfyui,
                          nodeMapping: { ...p.comfyui.nodeMapping, samplerNodeId: e.target.value },
                        },
                      }))
                    }
                  />
                </div>
                <div className="flex-1 mr-6">
                  <div className="field-label">步数</div>
                  <input
                    type="number"
                    className="uxp-input"
                    value={draft.comfyui.steps}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        comfyui: { ...p.comfyui, steps: Number(e.target.value) },
                      }))
                    }
                  />
                </div>
                <div className="flex-1">
                  <div className="field-label">CFG</div>
                  <input
                    type="number"
                    step={0.5}
                    className="uxp-input"
                    value={draft.comfyui.cfg}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        comfyui: { ...p.comfyui, cfg: Number(e.target.value) },
                      }))
                    }
                  />
                </div>
              </div>

              {healthMap.comfyui && (
                <div className={`health-msg ${healthMap.comfyui.ok ? 'ok' : 'fail'}`}>
                  {healthMap.comfyui.message}
                </div>
              )}
            </div>

            {/* 本地 SD WebUI / Forge 卡片 */}
            <div className="card">
              <div className="section-header">
                <span style={{ color: '#f0f0f0' }}>本地 SD WebUI / Forge</span>
                <div
                  role="button"
                  tabIndex={0}
                  className={`uxp-btn uxp-btn-sm ${testing === 'sd-webui' ? 'disabled' : ''}`}
                  onClick={() => void handleTest('sd-webui')}
                >
                  {testing === 'sd-webui' ? '检测中...' : '测试并拉取模型'}
                </div>
              </div>

              <div className="field-group">
                <div className="field-label">服务地址（启动需带 --api，支持隧道 URL）</div>
                <textarea
                  ref={sdBaseUrlRef}
                  className="uxp-textarea-sm"
                  value={draft.sdWebui.baseUrl}
                  placeholder="http://127.0.0.1:7860"
                  onInput={(e) => {
                    const val = (e.target as HTMLTextAreaElement).value;
                    setDraft((p) => ({ ...p, sdWebui: { ...p.sdWebui, baseUrl: val } }));
                  }}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      sdWebui: { ...p.sdWebui, baseUrl: e.target.value },
                    }))
                  }
                />
              </div>

              <div className="field-group">
                <div className="field-label">Checkpoint 模型</div>
                {sdModels.length > 0 ? (
                  <select
                    className="uxp-select"
                    value={draft.sdWebui.checkpoint}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        sdWebui: { ...p.sdWebui, checkpoint: e.target.value },
                      }))
                    }
                  >
                    <option value="">跟随 WebUI 当前模型</option>
                    {sdModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    className="uxp-input"
                    value={draft.sdWebui.checkpoint}
                    placeholder="留空则跟随当前已加载模型"
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        sdWebui: { ...p.sdWebui, checkpoint: e.target.value },
                      }))
                    }
                  />
                )}
              </div>

              <div className="field-group">
                <div className="field-label">采样器 (Sampler)</div>
                <input
                  type="text"
                  className="uxp-input"
                  value={draft.sdWebui.samplerName}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      sdWebui: { ...p.sdWebui, samplerName: e.target.value },
                    }))
                  }
                />
              </div>

              <div className="row mb-6">
                <div className="flex-1 mr-6">
                  <div className="field-label">步数</div>
                  <input
                    type="number"
                    className="uxp-input"
                    value={draft.sdWebui.steps}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        sdWebui: { ...p.sdWebui, steps: Number(e.target.value) },
                      }))
                    }
                  />
                </div>
                <div className="flex-1 mr-6">
                  <div className="field-label">CFG</div>
                  <input
                    type="number"
                    step={0.5}
                    className="uxp-input"
                    value={draft.sdWebui.cfgScale}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        sdWebui: { ...p.sdWebui, cfgScale: Number(e.target.value) },
                      }))
                    }
                  />
                </div>
                <div className="flex-1">
                  <div className="field-label">蒙版模糊</div>
                  <input
                    type="number"
                    className="uxp-input"
                    value={draft.sdWebui.maskBlur}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        sdWebui: { ...p.sdWebui, maskBlur: Number(e.target.value) },
                      }))
                    }
                  />
                </div>
              </div>

              {healthMap['sd-webui'] && (
                <div className={`health-msg ${healthMap['sd-webui'].ok ? 'ok' : 'fail'}`}>
                  {healthMap['sd-webui'].message}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* 底部保存栏 */}
      <footer className="settings-footer">
        <div role="button" tabIndex={0} className="uxp-btn" onClick={handleReset}>
          恢复默认
        </div>
        <div className="row-auto">
          <div role="button" tabIndex={0} className="uxp-btn mr-6" onClick={onClose}>
            取消
          </div>
          <div role="button" tabIndex={0} className="save-btn" onClick={handleSave}>
            保存配置
          </div>
        </div>
      </footer>
    </div>
  );
};
