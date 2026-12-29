package app.mora.ink

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.os.Build
import android.view.MotionEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.hypot

data class InkStroke(
    val pointerId: Int,
    val path: Path = Path(),
    val points: MutableList<PointF> = mutableListOf(),
    val paint: Paint
)

/**
 * Contract C14 native stylus scratchpad & dictation canvas view.
 * - TOOL_TYPE_FINGER returns false immediately (100% passthrough to RN ScrollView / swipes / buttons).
 * - TOOL_TYPE_STYLUS & TOOL_TYPE_ERASER / BUTTON_STYLUS_PRIMARY captured exclusively per pointerId.
 * - Uses getHistoricalX/Y for smooth 120Hz/240Hz curves and API 33+ FLAG_CANCELED palm rollback.
 * - Pure in-memory strokes: zero persistence, zero sync.
 */
class StylusInkView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
    private val onInkChange by EventDispatcher()
    private val committedStrokes = mutableListOf<InkStroke>()
    private val activeStrokes = mutableMapOf<Int, InkStroke>()
    private var activeStylusPointerId: Int = MotionEvent.INVALID_POINTER_ID

    var readOnly: Boolean = false
    var allowFingerDraw: Boolean = false
    var lastClearTrigger: String? = null
    var strokeColor: Int = Color.parseColor("#1E1A16")
    var strokeWidthPx: Float = 2.5f * resources.displayMetrics.density
    var showRuledLines: Boolean = false
    var lineSpacingPx: Float = 56f * resources.displayMetrics.density
    var lineColor: Int = Color.parseColor("#3364748B")

    private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1f * resources.displayMetrics.density
    }

    init {
        setWillNotDraw(false)
        isClickable = false
        isFocusable = false
    }

    fun applyClearTrigger(trigger: String?) {
        if (trigger != null && trigger != lastClearTrigger) {
            lastClearTrigger = trigger
            clearAll()
        }
    }

    fun clearAll() {
        committedStrokes.clear()
        activeStrokes.clear()
        activeStylusPointerId = MotionEvent.INVALID_POINTER_ID
        invalidate()
        emitInkState()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (readOnly) return false

        val action = event.actionMasked
        val actionIndex = event.actionIndex
        val toolType = event.getToolType(actionIndex)

        val isStylusOrEraser = toolType == MotionEvent.TOOL_TYPE_STYLUS ||
            toolType == MotionEvent.TOOL_TYPE_ERASER ||
            (allowFingerDraw && toolType == MotionEvent.TOOL_TYPE_FINGER)
        val isCanceledFlag = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            (event.flags and MotionEvent.FLAG_CANCELED) != 0

        if (action == MotionEvent.ACTION_DOWN && !isStylusOrEraser) {
            return false
        }

        when (action) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                if (!isStylusOrEraser) {
                    return activeStylusPointerId != MotionEvent.INVALID_POINTER_ID
                }
                val pid = event.getPointerId(actionIndex)
                val isEraser = toolType == MotionEvent.TOOL_TYPE_ERASER ||
                    (event.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0
                parent?.requestDisallowInterceptTouchEvent(true)
                activeStylusPointerId = pid
                if (isEraser) {
                    eraseNear(event.getX(actionIndex), event.getY(actionIndex))
                } else {
                    startStroke(pid, event.getX(actionIndex), event.getY(actionIndex))
                }
                invalidate()
                return true
            }

            MotionEvent.ACTION_MOVE -> {
                val pIdx = event.findPointerIndex(activeStylusPointerId)
                if (pIdx < 0) return false
                val moveTool = event.getToolType(pIdx)
                val isEraser = moveTool == MotionEvent.TOOL_TYPE_ERASER ||
                    (event.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0
                if (isEraser) {
                    for (h in 0 until event.historySize) {
                        eraseNear(event.getHistoricalX(pIdx, h), event.getHistoricalY(pIdx, h))
                    }
                    eraseNear(event.getX(pIdx), event.getY(pIdx))
                } else {
                    val stroke = activeStrokes[activeStylusPointerId] ?: return true
                    for (h in 0 until event.historySize) {
                        appendSmoothPoint(
                            stroke,
                            event.getHistoricalX(pIdx, h),
                            event.getHistoricalY(pIdx, h)
                        )
                    }
                    appendSmoothPoint(stroke, event.getX(pIdx), event.getY(pIdx))
                }
                invalidate()
                return true
            }

            MotionEvent.ACTION_POINTER_UP -> {
                val pid = event.getPointerId(actionIndex)
                if (pid == activeStylusPointerId) {
                    if (isCanceledFlag) {
                        activeStrokes.remove(pid)
                    } else {
                        commitStroke(pid)
                    }
                    activeStylusPointerId = MotionEvent.INVALID_POINTER_ID
                    parent?.requestDisallowInterceptTouchEvent(false)
                    invalidate()
                }
                return true
            }

            MotionEvent.ACTION_UP -> {
                if (activeStylusPointerId != MotionEvent.INVALID_POINTER_ID) {
                    if (isCanceledFlag) {
                        activeStrokes.remove(activeStylusPointerId)
                    } else {
                        commitStroke(activeStylusPointerId)
                    }
                    activeStylusPointerId = MotionEvent.INVALID_POINTER_ID
                    parent?.requestDisallowInterceptTouchEvent(false)
                    invalidate()
                    performClick()
                }
                return true
            }

            MotionEvent.ACTION_CANCEL -> {
                activeStrokes.clear()
                activeStylusPointerId = MotionEvent.INVALID_POINTER_ID
                parent?.requestDisallowInterceptTouchEvent(false)
                invalidate()
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    private fun startStroke(pid: Int, x: Float, y: Float) {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = strokeColor
            style = Paint.Style.STROKE
            strokeWidth = strokeWidthPx
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val stroke = InkStroke(pid, paint = paint)
        stroke.path.moveTo(x, y)
        stroke.points.add(PointF(x, y))
        activeStrokes[pid] = stroke
    }

    private fun appendSmoothPoint(stroke: InkStroke, x: Float, y: Float) {
        val last = stroke.points.lastOrNull() ?: return
        if (hypot(x - last.x, y - last.y) < 1.2f) return
        val midX = (last.x + x) * 0.5f
        val midY = (last.y + y) * 0.5f
        stroke.path.quadTo(last.x, last.y, midX, midY)
        stroke.points.add(PointF(x, y))
    }

    private fun commitStroke(pid: Int) {
        val stroke = activeStrokes.remove(pid) ?: return
        if (stroke.points.size == 1) {
            val pt = stroke.points[0]
            stroke.path.lineTo(pt.x + 0.1f, pt.y + 0.1f)
        } else {
            val last = stroke.points.last()
            stroke.path.lineTo(last.x, last.y)
        }
        committedStrokes.add(stroke)
        emitInkState()
    }

    private fun eraseNear(x: Float, y: Float) {
        val hitRadius = 18f * resources.displayMetrics.density
        val removed = committedStrokes.removeAll { stroke ->
            stroke.points.any { hypot(it.x - x, it.y - y) <= hitRadius }
        }
        if (removed) emitInkState()
    }

    private fun emitInkState() {
        onInkChange(
            mapOf(
                "hasInk" to committedStrokes.isNotEmpty(),
                "strokeCount" to committedStrokes.size
            )
        )
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (showRuledLines && lineSpacingPx > 0f) {
            linePaint.color = lineColor
            var y = lineSpacingPx
            while (y < height) {
                canvas.drawLine(0f, y, width.toFloat(), y, linePaint)
                y += lineSpacingPx
            }
        }
        committedStrokes.forEach { canvas.drawPath(it.path, it.paint) }
        activeStrokes.values.forEach { canvas.drawPath(it.path, it.paint) }
    }
}
