import React from 'react';
import { RotateCcw, Star } from 'lucide-react';
import { MediaSummary } from '../core/types';

interface MediaCardProps {
  item: MediaSummary;
  wide?: boolean;
  subtitle?: string;
  badge?: string;
  badgeAccent?: boolean;
  progressPct?: number;
  onClick: () => void;
  onResetProgress?: () => void;
}

export const MediaCard: React.FC<MediaCardProps> = ({
  item,
  wide = false,
  subtitle,
  badge,
  badgeAccent = false,
  progressPct,
  onClick,
  onResetProgress,
}) => {
  const imgSrc = wide ? item.backdrop || item.poster : item.poster || item.backdrop;

  return (
    <div
      className={`media-card ${wide ? 'wide' : ''}`}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <div className="card-poster">
        {imgSrc ? (
          <img src={imgSrc} alt={item.title} loading="lazy" />
        ) : (
          <div className="card-fallback">{item.title}</div>
        )}
        {badge && <span className={`card-badge ${badgeAccent ? 'accent' : ''}`}>{badge}</span>}
        {!badge && item.rating && (
          <span className="card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            <Star size={11} fill="#f5b942" color="#f5b942" /> {item.rating.toFixed(1)}
          </span>
        )}
        {onResetProgress && (
          <button
            className="card-badge right"
            title="Fortschritt zurücksetzen"
            onClick={(e) => {
              e.stopPropagation();
              onResetProgress();
            }}
            style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
          >
            <RotateCcw size={12} />
          </button>
        )}
        {typeof progressPct === 'number' && progressPct > 0 && (
          <div className="card-progress-bar">
            <div className="card-progress-fill" style={{ width: `${Math.min(100, Math.max(2, progressPct))}%` }} />
          </div>
        )}
      </div>
      <div className="card-title">{item.title}</div>
      <div className="card-sub">
        {subtitle || [item.year, item.type === 'movie' ? 'Film' : 'Serie'].filter(Boolean).join(' · ')}
      </div>
    </div>
  );
};
