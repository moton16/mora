import { Eraser, PenTool, RotateCcw, X } from 'lucide-react';
import { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';

interface FloatingScratchpadProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  /** Changing this key automatically clears strokes when moving to the next word */
  clearTrigger: string | number;
  showFab?: boolean;
}

/**
 * Overlay floating scratchpad column for stylus / handwriting practice.
 * Never steals layout space from the main vocabulary card when closed.
 */
export function FloatingScratchpad({
  open,
  onToggle,
  onClose,
  clearTrigger,
  showFab = true,
}: FloatingScratchpadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const [hasInk, setHasInk] = useState(false);
  const [mode, setMode] = useState<'pen' | 'eraser'>('pen');

  const clearCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasInk(false);
  }, []);

  useEffect(() => {
    void clearTrigger;
    clearCanvas();
  }, [clearTrigger, clearCanvas]);

  const getLocalPoint = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastPtRef.current = getLocalPoint(e);
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastPtRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const pt = getLocalPoint(e);
    const inkColor =
      getComputedStyle(document.documentElement).getPropertyValue('--mora-ink-default').trim() ||
      '#26221D';

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (mode === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = 26;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = inkColor;
      const pressure = e.pressure > 0 ? e.pressure : 0.5;
      ctx.lineWidth = 2.4 + pressure * 2.2;
    }

    ctx.beginPath();
    ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();

    lastPtRef.current = pt;
    if (mode === 'pen' && !hasInk) {
      setHasInk(true);
    }
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
    lastPtRef.current = null;
  };

  return (
    <>
      {showFab && !open && (
        <button
          type="button"
          className="mora-scratch-fab"
          onClick={onToggle}
          title="展开手写草稿（S）"
          aria-label="展开手写草稿"
        >
          <PenTool size={18} strokeWidth={1.7} />
        </button>
      )}

      {open && (
        <aside className="mora-scratch-drawer" aria-label="手写草稿">
          <header className="mora-scratch-drawer-head">
            <span className="mora-scratch-drawer-title">草稿</span>
            <div className="mora-scratch-drawer-tools">
              <button
                type="button"
                className={`mora-icon-btn ${mode === 'pen' ? 'is-active' : ''}`}
                onClick={() => setMode('pen')}
                title="书写"
                aria-label="书写"
              >
                <PenTool size={15} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className={`mora-icon-btn ${mode === 'eraser' ? 'is-active' : ''}`}
                onClick={() => setMode('eraser')}
                title="橡皮"
                aria-label="橡皮"
              >
                <Eraser size={15} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="mora-icon-btn"
                onClick={clearCanvas}
                disabled={!hasInk}
                title="清空"
                aria-label="清空"
              >
                <RotateCcw size={15} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="mora-icon-btn"
                onClick={onClose}
                title="收起草稿"
                aria-label="收起草稿"
              >
                <X size={16} strokeWidth={1.7} />
              </button>
            </div>
          </header>

          <div className="mora-scratch-canvas-wrap">
            {!hasInk && <span className="mora-scratch-empty-hint">提笔书写</span>}
            <canvas
              ref={canvasRef}
              width={680}
              height={960}
              className="mora-scratch-canvas"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            />
          </div>
        </aside>
      )}
    </>
  );
}
