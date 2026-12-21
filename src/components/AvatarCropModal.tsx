import React, { useEffect, useRef, useState } from 'react';
import { Upload, X, ZoomIn } from 'lucide-react';
import { api } from '../core/api';

interface AvatarCropModalProps {
  profileIndex: number;
  onUploaded: (avatarUrl: string) => void;
  onClose: () => void;
}

/**
 * Interactive profile picture cropper matching PC 0.2.29:
 * Drag to position, zoom slider, circular preview, exports 512x512 JPEG (< 512 KB) to rpc_profile_avatar_upload(p_attach: false).
 */
export const AvatarCropModal: React.FC<AvatarCropModalProps> = ({ profileIndex, onUploaded, onClose }) => {
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dragStart = useRef({ x: 0, y: 0, ox: 0, oy: 0 });
  const previewCanvas = useRef<HTMLCanvasElement | null>(null);

  const onFile = (file?: File) => {
    if (!file) return;
    setError('');
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        setImgEl(img);
        setZoom(1);
        setOffset({ x: 0, y: 0 });
      };
      img.onerror = () => setError('Bild konnte nicht geladen werden.');
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const drawToCanvas = (canvas: HTMLCanvasElement, size: number) => {
    if (!imgEl) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = size;
    canvas.height = size;
    ctx.fillStyle = '#0d0f14';
    ctx.fillRect(0, 0, size, size);

    const baseScale = Math.max(size / imgEl.naturalWidth, size / imgEl.naturalHeight);
    const scale = baseScale * zoom;
    const drawW = imgEl.naturalWidth * scale;
    const drawH = imgEl.naturalHeight * scale;
    const factor = size / 240;
    const dx = (size - drawW) / 2 + offset.x * factor;
    const dy = (size - drawH) / 2 + offset.y * factor;
    ctx.drawImage(imgEl, dx, dy, drawW, drawH);
  };

  useEffect(() => {
    if (previewCanvas.current && imgEl) {
      drawToCanvas(previewCanvas.current, 240);
    }
  });

  const handleUpload = async () => {
    if (!imgEl) return;
    setBusy(true);
    setError('');
    try {
      const out = document.createElement('canvas');
      drawToCanvas(out, 512);
      let quality = 0.88;
      let dataUrl = out.toDataURL('image/jpeg', quality);
      while (dataUrl.length > 650_000 && quality > 0.45) {
        quality -= 0.1;
        dataUrl = out.toDataURL('image/jpeg', quality);
      }
      const b64 = dataUrl.split(',')[1] || '';
      const res = await api.uploadCustomAvatar(profileIndex, b64, false);
      if (res?.avatar_url) {
        onUploaded(res.avatar_url);
      } else {
        setError('Hochladen fehlgeschlagen.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Hochladen fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>Eigenes Profilbild</h3>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>

        <label className="btn btn-secondary" style={{ width: '100%', marginBottom: 16 }}>
          <Upload size={16} /> Foto vom Gerät wählen
          <input
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </label>

        {imgEl && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                width: 240,
                height: 240,
                borderRadius: '50%',
                overflow: 'hidden',
                border: '2px solid rgba(255,255,255,0.35)',
                cursor: dragging ? 'grabbing' : 'grab',
                touchAction: 'none',
              }}
              onPointerDown={(e) => {
                setDragging(true);
                dragStart.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (!dragging) return;
                setOffset({
                  x: dragStart.current.ox + (e.clientX - dragStart.current.x),
                  y: dragStart.current.oy + (e.clientY - dragStart.current.y),
                });
              }}
              onPointerUp={() => setDragging(false)}
            >
              <canvas ref={previewCanvas} width={240} height={240} style={{ width: 240, height: 240 }} />
            </div>

            <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10 }}>
              <ZoomIn size={16} color="var(--text-muted)" />
              <input
                type="range"
                min={1}
                max={3}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                style={{ flex: 1 }}
              />
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{Math.round(zoom * 100)}%</span>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>
              Bild mit dem Finger oder der Maus in die Mitte ziehen.
            </p>
          </div>
        )}

        {error && <p style={{ color: 'var(--err)', fontSize: 13 }}>{error}</p>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
          <button className="btn btn-secondary" onClick={onClose}>Abbrechen</button>
          <button className="btn btn-primary" disabled={!imgEl || busy} onClick={handleUpload}>
            {busy ? 'Lädt hoch…' : 'Ausschnitt übernehmen'}
          </button>
        </div>
      </div>
    </div>
  );
};
