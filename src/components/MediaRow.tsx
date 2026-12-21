import React, { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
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
  const trackRef = useRef<HTMLDivElement | null>(null);

  if (!items.length) return null;

  const scrollByDir = (dir: -1 | 1) => {
    const el = trackRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.78), behavior: 'smooth' });
  };

  return (
    <section className="media-row">
      <div className="row-header">
        <h2 className="row-title">
          {title}
          {badge && <span className="tag" style={{ background: 'var(--accent-soft)', color: '#ff8a93' }}>{badge}</span>}
        </h2>
      </div>
      <div className="row-scroller">
        <button
          className="row-arrow left"
          aria-label="Nach links scrollen"
          onClick={() => scrollByDir(-1)}
        >
          <ChevronLeft size={24} />
        </button>

        <div className="row-track" ref={trackRef}>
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

        <button
          className="row-arrow right"
          aria-label="Nach rechts scrollen"
          onClick={() => scrollByDir(1)}
        >
          <ChevronRight size={24} />
        </button>
      </div>
    </section>
  );
};
