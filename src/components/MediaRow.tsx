import React from 'react';
import { MediaSummary } from '../core/types';
import { MediaCard } from './MediaCard';

interface MediaRowProps {
  title: string;
  badge?: string;
  items: Array<{
    media: MediaSummary;
    subtitle?: string;
    badge?: string;
    badgeAccent?: boolean;
    progressPct?: number;
    onResetProgress?: () => void;
    onClick?: () => void;
  }>;
  wide?: boolean;
  onSelect: (media: MediaSummary) => void;
}

export const MediaRow: React.FC<MediaRowProps> = ({ title, badge, items, wide = false, onSelect }) => {
  if (!items.length) return null;
  return (
    <section className="media-row">
      <div className="row-header">
        <h2 className="row-title">
          {title}
          {badge && <span className="tag" style={{ background: 'var(--accent-soft)', color: '#ff8a93' }}>{badge}</span>}
        </h2>
      </div>
      <div className="row-track">
        {items.map((entry, idx) => (
          <MediaCard
            key={`${entry.media.id}-${idx}`}
            item={entry.media}
            wide={wide}
            subtitle={entry.subtitle}
            badge={entry.badge}
            badgeAccent={entry.badgeAccent}
            progressPct={entry.progressPct}
            onResetProgress={entry.onResetProgress}
            onClick={() => (entry.onClick ? entry.onClick() : onSelect(entry.media))}
          />
        ))}
      </div>
    </section>
  );
};
