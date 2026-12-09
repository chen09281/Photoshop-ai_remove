import React from 'react';
import { useAppStore } from '../../store/useAppStore';

export const VariationGrid: React.FC = () => {
  const groups = useAppStore((s) => s.groups);
  const activeGroupId = useAppStore((s) => s.activeGroupId);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const selectVariation = useAppStore((s) => s.selectVariation);
  const deleteVariation = useAppStore((s) => s.deleteVariation);
  const selectGroup = useAppStore((s) => s.selectGroup);
  const runGeneration = useAppStore((s) => s.runGeneration);

  const activeGroup = groups.find((g) => g.id === activeGroupId) ?? groups[0];

  if (!activeGroup) {
    return (
      <div className="card">
        <div className="section-header">
          <span>候选变体</span>
          <span className="section-sub">0/0</span>
        </div>
        <div className="empty-hint">
          框选画布区域并点击「生成」，候选变体将在此处展示并支持一键无损切换
        </div>
      </div>
    );
  }

  const activeIndex = Math.max(
    0,
    activeGroup.variations.findIndex((v) => v.id === activeGroup.activeVariationId)
  );
  const total = activeGroup.variations.length;

  const stepVariation = (delta: number) => {
    if (total <= 1) return;
    const nextIdx = (activeIndex + delta + total) % total;
    void selectVariation(activeGroup.id, activeGroup.variations[nextIdx].id);
  };

  return (
    <div className="card">
      <div className="section-header">
        <span>
          候选变体 ({activeIndex + 1}/{total})
        </span>
        <div className="row-auto">
          <div
            role="button"
            className={`uxp-btn uxp-btn-icon mr-4 ${total <= 1 ? 'disabled' : ''}`}
            onClick={() => stepVariation(-1)}
            title="上一个变体"
          >
            ‹
          </div>
          <div
            role="button"
            className={`uxp-btn uxp-btn-icon mr-4 ${total <= 1 ? 'disabled' : ''}`}
            onClick={() => stepVariation(1)}
            title="下一个变体"
          >
            ›
          </div>
          <div
            role="button"
            className={`uxp-btn uxp-btn-icon ${isGenerating ? 'disabled' : ''}`}
            onClick={() => !isGenerating && void runGeneration(true)}
            title="在当前生成组中追加新变体"
          >
            +
          </div>
        </div>
      </div>

      {groups.length > 1 && (
        <div className="mb-8">
          <select
            className="uxp-select"
            value={activeGroup.id}
            onChange={(e) => selectGroup(e.target.value)}
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.groupName} ({g.variations.length}张 · {g.modelName})
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="variation-grid">
        {activeGroup.variations.map((item, idx) => {
          const isActive = item.id === activeGroup.activeVariationId;
          const isThird = (idx + 1) % 3 === 0;
          return (
            <div
              key={item.id}
              className={`variation-card ${isActive ? 'active' : ''} ${isThird ? 'third' : ''}`}
              onClick={() => void selectVariation(activeGroup.id, item.id)}
              title={`变体 #${idx + 1}${item.seed ? ` · Seed ${item.seed}` : ''}`}
            >
              <img src={item.thumbnailDataUrl} alt={`变体 ${idx + 1}`} />
              {isActive && <div className="variation-badge">✓</div>}
              <div
                role="button"
                className="variation-delete"
                title="删除此变体图层"
                onClick={(e) => {
                  e.stopPropagation();
                  void deleteVariation(activeGroup.id, item.id);
                }}
              >
                ×
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
