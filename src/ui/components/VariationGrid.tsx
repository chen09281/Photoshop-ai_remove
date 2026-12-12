import React from 'react';
import { useAppStore } from '../../store/useAppStore';

export const VariationGrid: React.FC = () => {
  const groups = useAppStore((s) => s.groups);
  const activeGroupId = useAppStore((s) => s.activeGroupId);
  const busy = useAppStore((s) => s.isGenerating || s.isChangingVariation);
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

  const locked = busy || activeGroup.documentId === undefined;
  const stepVariation = (delta: number) => {
    if (locked || total <= 1) return;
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
            className={`uxp-btn uxp-btn-icon mr-4 ${locked || total <= 1 ? 'disabled' : ''}`}
            onClick={() => stepVariation(-1)}
            title="上一个变体"
          >
            ‹
          </div>
          <div
            role="button"
            className={`uxp-btn uxp-btn-icon mr-4 ${locked || total <= 1 ? 'disabled' : ''}`}
            onClick={() => stepVariation(1)}
            title="下一个变体"
          >
            ›
          </div>
          <div
            role="button"
            className={`uxp-btn uxp-btn-icon ${locked ? 'disabled' : ''}`}
            onClick={() => !locked && void runGeneration(true)}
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
            disabled={busy}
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

      {activeGroup.documentId === undefined && (
        <div className="empty-hint">旧记录缺少文档信息，仅可预览。请重新生成。</div>
      )}
      <div className="variation-grid" aria-disabled={locked}>
        {activeGroup.variations.map((item, idx) => {
          const isActive = item.id === activeGroup.activeVariationId;
          const isThird = (idx + 1) % 3 === 0;
          return (
            <div
              key={item.id}
              className={`variation-card ${isActive ? 'active' : ''} ${isThird ? 'third' : ''}`}
              onClick={() => !locked && void selectVariation(activeGroup.id, item.id)}
              title={`变体 #${idx + 1}${item.seed !== undefined ? ` · Seed ${item.seed}` : ''}`}
            >
              <img src={item.thumbnailDataUrl} alt={`变体 ${idx + 1}`} />
              {isActive && <div className="variation-badge">✓</div>}
              <div
                role="button"
                className="variation-delete"
                style={locked ? { display: 'none' } : undefined}
                title="删除此变体图层"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!locked) void deleteVariation(activeGroup.id, item.id);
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
