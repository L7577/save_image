import React from 'react';
import styles from '../styles/Toolbar.module.css';

interface ToolbarProps {
  minSize: number;
  onMinSizeChange: (size: number) => void;
  showSelectedOnly: boolean;
  onShowSelectedOnlyChange: (show: boolean) => void;
  showSourceOnly: boolean;
  onShowSourceOnlyChange: (show: boolean) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onInvertSelection: () => void;
  totalCount: number;
  visibleCount: number;
  selectedCount: number;
  sourceCount: number;
}

const SIZE_OPTIONS = [
  { value: 0, label: '全部' },
  { value: 50, label: '≥50px' },
  { value: 100, label: '≥100px' },
  { value: 200, label: '≥200px' },
  { value: 300, label: '≥300px' },
  { value: 500, label: '≥500px' },
];

export const Toolbar: React.FC<ToolbarProps> = ({
  minSize,
  onMinSizeChange,
  showSelectedOnly,
  onShowSelectedOnlyChange,
  showSourceOnly,
  onShowSourceOnlyChange,
  onSelectAll,
  onDeselectAll,
  onInvertSelection,
  totalCount,
  visibleCount,
  selectedCount,
  sourceCount,
}) => {
  return (
    <div className={styles.toolbar}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', fontWeight: 600, color: showSourceOnly ? '#4a90d9' : '#333' }}>
        <input
          type="checkbox"
          checked={showSourceOnly}
          onChange={(e) => onShowSourceOnlyChange(e.target.checked)}
        />
        📷 仅显示源图
      </label>
      <span className={styles.count}>
        ({showSourceOnly ? sourceCount : totalCount}张)
      </span>

      <div className={styles.actions}>
        <select
          id="min-size"
          value={minSize}
          onChange={(e) => onMinSizeChange(Number(e.target.value))}
          style={{ padding: '4px 6px', border: '1px solid #d0d0d0', borderRadius: 4, fontSize: 12, background: '#fff' }}
        >
          {SIZE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={showSelectedOnly}
            onChange={(e) => onShowSelectedOnlyChange(e.target.checked)}
          />
          已选
        </label>
        <button onClick={onSelectAll}>全选</button>
        <button onClick={onInvertSelection}>反选</button>
      </div>
    </div>
  );
};
