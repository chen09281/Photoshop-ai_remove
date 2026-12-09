import React from 'react';
import { createThumbnailDataUrl } from '../../imaging/pngCodec';
import { pickImageFile } from '../../ps/filePicker';
import { captureCurrentLayerAsReference } from '../../ps/layerManager';
import { isInsidePhotoshop } from '../../ps/uxpRuntime';
import { useAppStore } from '../../store/useAppStore';
import type { GenerationMode } from '../../types/generation';

const MODE_OPTIONS: Array<{ id: GenerationMode; label: string }> = [
  { id: 'inpaint', label: '局部重绘' },
  { id: 'outpaint', label: '创成式扩展' },
  { id: 'remove', label: '智能移除' },
  { id: 'img2img', label: '全图编辑' },
];

const QUICK_PRESETS = [
  '自然柔光，电影质感',
  '移除杂物，自然补全背景',
  '商业精修，细节清晰',
  '替换为木质纹理，真实投影',
];

export const PromptBox: React.FC = () => {
  const mode = useAppStore((s) => s.mode);
  const prompt = useAppStore((s) => s.prompt);
  const references = useAppStore((s) => s.references);
  const setMode = useAppStore((s) => s.setMode);
  const setPrompt = useAppStore((s) => s.setPrompt);
  const addReference = useAppStore((s) => s.addReference);
  const removeReference = useAppStore((s) => s.removeReference);

  const handlePickReference = async () => {
    try {
      const picked = await pickImageFile();
      if (!picked) return;
      addReference({
        id: `ref_${Date.now()}`,
        name: picked.name,
        dataUrl: createThumbnailDataUrl(picked.bytes, 200),
        pngBytes: picked.bytes,
      });
    } catch (err) {
      useAppStore.setState({
        errorMessage: err instanceof Error ? err.message : '读取参考图失败',
      });
    }
  };

  const handleGrabLayer = async () => {
    try {
      const refImg = await captureCurrentLayerAsReference();
      addReference(refImg);
    } catch (err) {
      useAppStore.setState({
        errorMessage: err instanceof Error ? err.message : '抓取图层失败',
      });
    }
  };

  const placeholder =
    mode === 'remove'
      ? '智能移除模式：可留空，自动清除选区物体并补全背景'
      : mode === 'outpaint'
        ? '创成式扩展模式：可留空自动延展画面，或描述要延展的景物...'
        : mode === 'img2img'
          ? '全图编辑模式：描述风格、光影或画面修改方向...'
          : '局部重绘：留空默认自动清除选区内物体；或输入要替换/生成的内容...';

  return (
    <>
      <div className="mode-tabs">
        {MODE_OPTIONS.map((item) => (
          <div
            key={item.id}
            role="button"
            className={`mode-tab ${mode === item.id ? 'active' : ''}`}
            onClick={() => setMode(item.id)}
          >
            {item.label}
          </div>
        ))}
      </div>

      <div className="card">
        <div className="section-header">
          <span>提示词 Prompt</span>
          {prompt.length > 0 && (
            <div role="button" className="link-btn" onClick={() => setPrompt('')}>
              清空
            </div>
          )}
        </div>

        <textarea
          className="prompt-textarea"
          value={prompt}
          onInput={(e) => setPrompt((e.target as HTMLTextAreaElement).value)}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={placeholder}
        />

        <div className="preset-wrap">
          {QUICK_PRESETS.map((preset) => (
            <div
              key={preset}
              role="button"
              className="preset-chip"
              onClick={() => setPrompt(prompt ? `${prompt}，${preset}` : preset)}
            >
              + {preset}
            </div>
          ))}
        </div>

        <div className="ref-strip">
          {references.map((ref) => (
            <div key={ref.id} className="ref-thumb" title={ref.name}>
              <img src={ref.dataUrl} alt={ref.name} />
              <div
                role="button"
                className="ref-remove"
                onClick={() => removeReference(ref.id)}
                title="移除参考图"
              >
                ×
              </div>
            </div>
          ))}

          <div role="button" className="ref-add-btn" onClick={() => void handlePickReference()}>
            + 参考图
          </div>

          {isInsidePhotoshop() && (
            <div
              role="button"
              className="ref-add-btn"
              onClick={() => void handleGrabLayer()}
              title="直接抓取当前 Photoshop 活动图层作为参考图"
            >
              抓取当前图层
            </div>
          )}
        </div>
      </div>
    </>
  );
};
