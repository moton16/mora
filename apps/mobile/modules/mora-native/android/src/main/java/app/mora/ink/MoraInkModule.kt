package app.mora.ink

import android.graphics.Color
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MoraInkModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("MoraInk")

        View(StylusInkView::class) {
            Events("onInkChange")

            Prop("clearTrigger") { view: StylusInkView, trigger: String? ->
                view.applyClearTrigger(trigger)
            }

            Prop("readOnly") { view: StylusInkView, readOnly: Boolean ->
                view.readOnly = readOnly
            }

            Prop("allowFingerDraw") { view: StylusInkView, allow: Boolean ->
                view.allowFingerDraw = allow
            }

            Prop("penColor") { view: StylusInkView, colorHex: String? ->
                if (!colorHex.isNullOrBlank()) {
                    runCatching { view.strokeColor = Color.parseColor(colorHex) }
                }
            }

            Prop("strokeWidth") { view: StylusInkView, widthDp: Float ->
                val density = view.resources.displayMetrics.density
                view.strokeWidthPx = widthDp.coerceIn(0.8f, 12f) * density
            }

            Prop("showRuledLines") { view: StylusInkView, show: Boolean ->
                view.showRuledLines = show
                view.invalidate()
            }

            Prop("lineSpacing") { view: StylusInkView, spacingDp: Float ->
                val density = view.resources.displayMetrics.density
                view.lineSpacingPx = spacingDp.coerceIn(24f, 120f) * density
                view.invalidate()
            }

            Prop("lineColor") { view: StylusInkView, colorHex: String? ->
                if (!colorHex.isNullOrBlank()) {
                    runCatching {
                        view.lineColor = Color.parseColor(colorHex)
                        view.invalidate()
                    }
                }
            }

            AsyncFunction("clear") { view: StylusInkView ->
                view.clearAll()
            }
        }
    }
}
