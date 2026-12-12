import React, { useEffect, useState } from 'react';
import { subscribePhotoshopEvents } from '../ps/selectionWatcher';
import { isInsidePhotoshop } from '../ps/uxpRuntime';
import { createProvider, PROVIDER_META } from '../providers/registry';
import { useAppStore } from '../store/useAppStore';
import { useConfigStore } from '../store/useConfigStore';
import type { ProviderKind } from '../types/provider';
import { ParamControls } from './components/ParamControls';
import { PromptBox } from './components/PromptBox';
import { SettingsModal } from './components/SettingsModal';
import { VariationGrid } from './components/VariationGrid';

const PROVIDER_ORDER: ProviderKind[] = [
  'nano-banana',
  'openai-image',
  'localgen-studio',
  'comfyui',
  'sd-webui',
];

export const App: React.FC = () => {
  const [showSettings, setShowSettings] = useState(false);
  const [engineOnline, setEngineOnline] = useState<boolean | null>(null);

  const config = useConfigStore((s) => s.config);
  const setActiveProvider = useConfigStore((s) => s.setActiveProvider);

  const docSnapshot = useAppStore((s) => s.docSnapshot);
  const mode = useAppStore((s) => s.mode);
  const prompt = useAppStore((s) => s.prompt);
  const params = useAppStore((s) => s.params);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const canCancel = useAppStore((s) => s.abortController !== null);
  const progress = useAppStore((s) => s.progress);
  const errorMessage = useAppStore((s) => s.errorMessage);
  const refreshDocument = useAppStore((s) => s.refreshDocument);
  const runGeneration = useAppStore((s) => s.runGeneration);
  const cancelGeneration = useAppStore((s) => s.cancelGeneration);
  const clearError = useAppStore((s) => s.clearError);

  useEffect(() => {
    void refreshDocument();
    const unsub = subscribePhotoshopEvents(() => {
      void refreshDocument();
    });
    return unsub;
  }, [refreshDocument]);

  useEffect(() => {
    let cancelled = false;
    const active = config.activeProvider;
    const meta = PROVIDER_META[active];

    if (!meta.isLocal) {
      const hasKey =
        active === 'nano-banana'
          ? Boolean(config.nanoBanana.apiKey.trim())
          : Boolean(config.openaiImage.apiKey.trim());
      setEngineOnline(hasKey);
      return;
    }

    setEngineOnline(null);
    const provider = createProvider(active, config);
    provider.testConnection().then((res) => {
      if (!cancelled) setEngineOnline(res.ok);
    });

    return () => {
      cancelled = true;
    };
  }, [
    config.activeProvider,
    config.nanoBanana.apiKey,
    config.openaiImage.apiKey,
    config.localgenStudio.baseUrl,
    config.comfyui.baseUrl,
    config.sdWebui.baseUrl,
  ]);

  if (showSettings) {
    return <SettingsModal onClose={() => setShowSettings(false)} />;
  }

  const selectionSummary = !isInsidePhotoshop()
    ? '浏览器预览模式'
    : !docSnapshot.hasDocument
      ? '未打开文档'
      : docSnapshot.hasSelection && docSnapshot.selectionBounds
        ? `选区 ${docSnapshot.selectionBounds.right - docSnapshot.selectionBounds.left}×${docSnapshot.selectionBounds.bottom - docSnapshot.selectionBounds.top}px`
        : `全画布 ${docSnapshot.width}×${docSnapshot.height}px`;

  return (
    <div className="app-shell">
      {/* 顶部栏 */}
      <header className="top-header">
        <div className="brand-title">
          <span className="brand-star">✦</span>
          <span>AI 创成式生成</span>
        </div>

        <div className="header-actions">
          <span
            className={`status-dot ${
              engineOnline === true ? 'online' : engineOnline === false ? 'offline' : ''
            }`}
          />
          <select
            className="engine-select"
            value={config.activeProvider}
            onChange={(e) => setActiveProvider(e.target.value as ProviderKind)}
          >
            {PROVIDER_ORDER.map((kind) => (
              <option key={kind} value={kind}>
                [{PROVIDER_META[kind].badge}] {PROVIDER_META[kind].shortLabel}
              </option>
            ))}
          </select>

          <div
            role="button"
            className="uxp-btn uxp-btn-sm"
            onClick={() => setShowSettings(true)}
            title="引擎与 API 配置"
          >
            设置
          </div>
        </div>
      </header>

      {/* 主体内容区 */}
      <main className="panel-body">
        <PromptBox />

        {!isGenerating ? (
          <div
            role="button"
            tabIndex={0}
            className="primary-btn"
            onClick={() => void runGeneration(false)}
          >
            {mode === 'remove' || (mode === 'inpaint' && !prompt.trim())
              ? `✦ 清除选区 (${params.count} 张变体)`
              : `✦ 生成 (${params.count} 张变体)`}
          </div>
        ) : !canCancel ? (
          <div className="primary-btn disabled" aria-disabled="true">正在写入图层…</div>
        ) : (
          <div
            role="button"
            tabIndex={0}
            className="primary-btn danger-btn"
            onClick={cancelGeneration}
          >
            ■ 停止生成
          </div>
        )}

        {progress && (
          <div className="progress-box">
            <div className="param-label">
              <span>{progress.stage}</span>
              <span>{progress.detail ?? `${progress.percent}%`}</span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
            </div>
          </div>
        )}

        {errorMessage && (
          <div className="error-banner">
            <span className="flex-1 mr-6">{errorMessage}</span>
            <div
              role="button"
              className="link-btn"
              style={{ color: '#ffc5c9', fontSize: 14 }}
              onClick={clearError}
            >
              ×
            </div>
          </div>
        )}

        <VariationGrid />
        <ParamControls />
      </main>

      {/* 底部画布与图层状态栏 */}
      <footer className="bottom-bar">
        <span>{selectionSummary}</span>
        <span className="layer-pill" title={docSnapshot.activeLayerName || '无活动图层'}>
          {docSnapshot.activeLayerName || 'AI Fill Group'}
        </span>
      </footer>
    </div>
  );
};
