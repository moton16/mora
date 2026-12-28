import { Eraser, PenTool, RotateCcw } from 'lucide-react';
import { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';

interface InkScratchpadProps {
  /** Changing this key clears the scratchpad automatically (matches Kotlin StylusInkView clearTrigger) */
  clearTrigger: string | number;
  title?: string;
  hint?: string;
}

export function InkScratchpad({
  clearTrigger,
  title = '随手草稿层 · 切词自动清屏',
  hint = '支持手写笔 / 鼠标划拉拼写与音节，零落盘、零同步',
}: InkScratchpadProps) {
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

  // Auto-clear when word changes (matches C14 StylusInkView contract)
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
      '#2B2620';

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (mode === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = 24;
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
    <section className="mora-scratchpad-card">
      <header className="mora-scratchpad-header">
        <div>
          <div className="mora-scratchpad-title">{title}</div>
          <div className="mora-scratchpad-hint">{hint}</div>
        </div>
        <div className="mora-scratchpad-tools">
          <button
            type="button"
            className={`mora-icon-pill ${mode === 'pen' ? 'is-active' : ''}`}
            onClick={() => setMode('pen')}
            title="笔尖模式"
          >
            <PenTool size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className={`mora-icon-pill ${mode === 'eraser' ? 'is-active' : ''}`}
            onClick={() => setMode('eraser')}
            title="橡皮擦"
          >
            <Eraser size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="mora-icon-pill"
            onClick={clearCanvas}
            disabled={!hasInk}
            title="清空草稿"
          >
            <RotateCcw size={14} strokeWidth={1.75} />
          </button>
        </div>
      </header>

      <div className="mora-scratchpad-stage">
        {!hasInk && <div className="mora-scratchpad-placeholder">提笔或拖动鼠标在此拼写练习……</div>}
        <canvas
          ref={canvasRef}
          width={840}
          height={460}
          className="mora-scratchpad-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        />
      </div>
    </section>
  );
}
