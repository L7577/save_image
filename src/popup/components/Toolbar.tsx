import React from 'react';
import styles from '../styles/Toolbar.module.css';

type MediaTab = 'image' | 'video';

interface ToolbarProps {
  activeTab: MediaTab;
  onTabChange: (tab: MediaTab) => void;
  imageCount: number;
  videoCount: number;
  // Image props
  minSize?: number;
  onMinSizeChange?: (size: number) => void;
  showSelectedOnly?: boolean;
  onShowSelectedOnlyChange?: (show: boolean) => void;
  showSourceOnly?: boolean;
  onShowSourceOnlyChange?: (show: boolean) => void;
  sourceCount?: number;
  // Common
  onSelectAll: () => void;
  onDeselectAll: () => void;
  totalCount: number;
  selectedCount: number;
}

const SIZE_OPTIONS = [
  { value: 0, label: '全部' }, { value: 50, label: '≥50px' }, { value: 100, label: '≥100px' },
  { value: 200, label: '≥200px' }, { value: 300, label: '≥300px' }, { value: 500, label: '≥500px' },
];

export const Toolbar: React.FC<ToolbarProps> = ({
  activeTab, onTabChange, imageCount, videoCount,
  minSize = 0, onMinSizeChange,
  showSelectedOnly = false, onShowSelectedOnlyChange,
  showSourceOnly = false, onShowSourceOnlyChange, sourceCount = 0,
  onSelectAll, onDeselectAll, totalCount, selectedCount,
}) => (
  <div className={styles.toolbar}>
    <div className={styles.tabs}>
      <button className={`${styles.tab} ${activeTab === 'image' ? styles.tabActive : ''}`} onClick={() => onTabChange('image')}>{`🖼️ 图片 (${imageCount})`}</button>
      <button className={`${styles.tab} ${activeTab === 'video' ? styles.tabActive : ''}`} onClick={() => onTabChange('video')}>{`📹 视频 (${videoCount})`}</button>
    </div>

    {activeTab === 'image' && (
      <>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', fontWeight: 600, color: showSourceOnly ? '#4a90d9' : '#333' }}>
          <input type="checkbox" checked={showSourceOnly} onChange={(e) => onShowSourceOnlyChange?.(e.target.checked)} />
          📷 仅显示源图
        </label>
        <span className={styles.count}>({showSourceOnly ? sourceCount : totalCount}张)</span>
      </>
    )}

    <div className={styles.actions}>
      {activeTab === 'image' && onMinSizeChange && (
        <select value={minSize} onChange={(e) => onMinSizeChange(Number(e.target.value))}
          style={{ padding: '4px 6px', border: '1px solid #d0d0d0', borderRadius: 4, fontSize: 12, background: '#fff' }}>
          {SIZE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
      {activeTab === 'image' && onShowSelectedOnlyChange && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer' }}>
          <input type="checkbox" checked={showSelectedOnly} onChange={(e) => onShowSelectedOnlyChange(e.target.checked)} />
          已选
        </label>
      )}
      <button onClick={onSelectAll}>全选</button>
      <button onClick={onDeselectAll}>取消</button>
    </div>
  </div>
);
