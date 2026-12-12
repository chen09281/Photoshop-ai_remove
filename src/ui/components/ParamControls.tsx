import React, { useState } from 'react';
import { useConfigStore } from '../../store/useConfigStore';
import { useAppStore } from '../../store/useAppStore';

export const ParamControls: React.FC = () => {
  const [expanded, setExpanded] = useState(true);
  const model = useConfigStore((s) =>
    s.config.activeProvider === 'localgen-studio' ? s.config.localgenStudio.model.trim() : ''
  );
  const lama = model === 'lama-cleaner';
  const qwen = model.startsWith('qwen-image-edit');
  const params = useAppStore((s) => s.params);
  const negativePrompt = useAppStore((s) => s.negativePrompt);
  const updateParams = useAppStore((s) => s.updateParams);
  const setNegativePrompt = useAppStore((s) => s.setNegativePrompt);

  return (
    <div className="card">
      <div
        className="section-header"
        style={{ cursor: 'pointer', marginBottom: expanded ? 8 : 0 }}
        onClick={() => setExpanded((v) => !v)}
      >
        <span>{expanded ? '▾ 高级参数' : '▸ 高级参数'}</span>
        <span className="section-sub">
          {params.count}张 · 外扩{Math.round(params.contextPaddingRatio * 100)}% · 羽化
          {params.featherRadius}px
        </span>
      </div>

      {expanded && (
        <div className="col">
          <div className="row mb-8">
            <div className="flex-1 mr-8">
              <div className="param-label">
                <span>变体数量</span>
                <span>{params.count} 张</span>
              </div>
              <input
                type="range"
                className="param-slider"
                min={1}
                max={4}
                step={1}
                value={params.count}
                onChange={(e) => updateParams({ count: Number(e.target.value) })}
              />
            </div>

            <div className="flex-1">
              <div className="field-label">最大边长</div>
              <select
                className="uxp-select"
                value={params.maxDimension}
                onChange={(e) => updateParams({ maxDimension: Number(e.target.value) })}
              >
                <option value={512}>512px (极速)</option>
                <option value={1024}>1024px (推荐)</option>
                <option value={1536}>1536px (高清)</option>
                <option value={2048}>2048px (超清)</option>
              </select>
            </div>
          </div>

          <div className="param-row">
            <div className="param-label">
              <span>上下文外扩 (Context Padding)</span>
              <span>{Math.round(params.contextPaddingRatio * 100)}%</span>
            </div>
            <input
              type="range"
              className="param-slider"
              min={0.1}
              max={1.0}
              step={0.05}
              value={params.contextPaddingRatio}
              onChange={(e) => updateParams({ contextPaddingRatio: Number(e.target.value) })}
            />
          </div>

          <div className="param-row">
            <div className="param-label">
              <span>蒙版羽化 (Feather)</span>
              <span>{params.featherRadius}px</span>
            </div>
            <input
              type="range"
              className="param-slider"
              min={0}
              max={40}
              step={1}
              value={params.featherRadius}
              onChange={(e) => updateParams({ featherRadius: Number(e.target.value) })}
            />
          </div>

          {(lama || qwen) && (
            <div className="empty-hint">
              {lama ? 'LaMa 仅按选区消除，不使用参考图、种子、强度或负向提示词。'
                : '当前 Qwen 模型不支持参考图或重绘强度。'}
            </div>
          )}
          <div className="param-row">
            <div className="param-label">
              <span>重绘强度 (Denoising)</span>
              <span>{params.strength.toFixed(2)}</span>
            </div>
            <input
              type="range"
              className="param-slider"
              min={0.2}
              max={1.0}
              step={0.05}
              disabled={lama || qwen}
              value={params.strength}
              onChange={(e) => updateParams({ strength: Number(e.target.value) })}
            />
          </div>

          <div className="row">
            <div className="flex-1 mr-8">
              <div className="field-label">随机种子 (-1)</div>
              <input
                type="number"
                className="uxp-input"
                disabled={lama}
                value={params.seed}
                onChange={(e) => updateParams({ seed: Number(e.target.value) })}
              />
            </div>
            <div className="flex-1">
              <div className="field-label">负向提示词</div>
              <input
                type="text"
                className="uxp-input"
                placeholder="blurry, watermark..."
                disabled={lama}
                value={negativePrompt}
                onChange={(e) => setNegativePrompt(e.target.value)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
