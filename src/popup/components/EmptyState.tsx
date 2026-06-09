import React from 'react';
import styles from '../styles/EmptyState.module.css';

interface EmptyStateProps {
  type: 'empty' | 'error';
  message?: string;
  onRetry?: () => void;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ type, message, onRetry }) => {
  return (
    <div className={styles.container}>
      <div className={styles.icon}>{type === 'empty' ? '🖼️' : '⚠️'}</div>
      <div className={styles.message}>
        {message || (type === 'empty' ? '此页面未检测到图片' : '扫描失败')}
      </div>
      {onRetry && (
        <button className={styles.retryButton} onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  );
};
