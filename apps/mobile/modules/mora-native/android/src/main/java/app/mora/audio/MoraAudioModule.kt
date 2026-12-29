@file:OptIn(UnstableApi::class)

package app.mora.audio

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class MoraAudioModule : Module() {
    private var clipPlayer: ExoPlayer? = null
    private var soundFeedback: MoraSoundFeedback? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    private fun ensureSoundFeedback(): MoraSoundFeedback? {
        val existing = soundFeedback
        if (existing != null) return existing
        val ctx = appContext.reactContext ?: return null
        val created = MoraSoundFeedback(ctx)
        created.warmUp()
        soundFeedback = created
        return created
    }

    private fun ensureClipPlayer(): ExoPlayer {
        val existing = clipPlayer
        if (existing != null) return existing
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        val packsDir = File(ctx.filesDir, "audio/packs")
        val defaultFactory = DefaultDataSource.Factory(ctx)
        val mpackFactory = MpackDataSource.Factory(packsDir)
        val routingFactory = DataSource.Factory {
            RoutingDataSource(mpackFactory.createDataSource(), defaultFactory.createDataSource())
        }
        val mediaSourceFactory = DefaultMediaSourceFactory(ctx).setDataSourceFactory(routingFactory)
        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
            .build()
        val created = ExoPlayer.Builder(ctx)
            .setMediaSourceFactory(mediaSourceFactory)
            .setAudioAttributes(audioAttrs, /* handleAudioFocus = */ true)
            .build()
        clipPlayer = created
        return created
    }

    override fun definition() = ModuleDefinition {
        Name("MoraAudio")

        OnCreate {
            ensureSoundFeedback()
        }

        OnDestroy {
            soundFeedback?.release()
            soundFeedback = null
            mainHandler.post {
                clipPlayer?.release()
                clipPlayer = null
            }
        }

        Function("playUiSound") { cue: String ->
            ensureSoundFeedback()?.playCue(cue)
        }

        Function("triggerHaptic") { kind: String ->
            val fb = ensureSoundFeedback() ?: return@Function
            val view = appContext.currentActivity?.window?.decorView
            if (view != null) {
                mainHandler.post {
                    fb.performHaptic(view, kind)
                }
            }
        }

        AsyncFunction("playClip") { uriString: String ->
            mainHandler.post {
                val player = ensureClipPlayer()
                val builder = MediaItem.Builder().setUri(Uri.parse(uriString))
                if (uriString.startsWith("mpack://") || uriString.endsWith(".ogg")) {
                    builder.setMimeType(MimeTypes.AUDIO_OGG)
                }
                player.stop()
                player.setMediaItem(builder.build())
                player.prepare()
                player.play()
            }
            true
        }

        AsyncFunction("stopClip") {
            mainHandler.post { clipPlayer?.stop() }
            true
        }

        AsyncFunction("startWalkman") { tracksRaw: List<Map<String, Any?>>, configRaw: Map<String, Any?> ->
            val ctx = appContext.reactContext ?: return@AsyncFunction false
            val tracks = tracksRaw.mapNotNull { item ->
                val wordId = item["wordId"] as? String ?: return@mapNotNull null
                val wordUri = item["wordUri"] as? String ?: return@mapNotNull null
                val exampleUri = item["exampleUri"] as? String
                val title = (item["title"] as? String) ?: wordId
                val subtitle = (item["subtitle"] as? String) ?: ""
                WalkmanTrackSpec(wordId, wordUri, exampleUri, title, subtitle)
            }
            val pauseAfterWordMs = (configRaw["pauseAfterWordMs"] as? Number)?.toLong() ?: 1200L
            val pauseAfterItemMs = (configRaw["pauseAfterItemMs"] as? Number)?.toLong() ?: 1800L
            val repeatAll = (configRaw["repeatAll"] as? Boolean) ?: true
            val config = WalkmanConfig(pauseAfterWordMs, pauseAfterItemMs, repeatAll)

            MoraPlaybackBridge.submitWalkmanQueue(tracks, config)
            val intent = Intent(ctx, MoraPlaybackService::class.java)
            ctx.startService(intent)
            true
        }

        AsyncFunction("pauseWalkman") {
            MoraPlaybackBridge.dispatchPlayerAction { it.pause() }
            true
        }

        AsyncFunction("resumeWalkman") {
            MoraPlaybackBridge.dispatchPlayerAction { it.play() }
            true
        }

        AsyncFunction("stopWalkman") {
            MoraPlaybackBridge.dispatchPlayerAction {
                it.stop()
                it.clearMediaItems()
            }
            true
        }

        AsyncFunction("nextTrack") {
            MoraPlaybackBridge.dispatchPlayerAction { it.seekToNextMediaItem() }
            true
        }

        AsyncFunction("previousTrack") {
            MoraPlaybackBridge.dispatchPlayerAction { it.seekToPreviousMediaItem() }
            true
        }

        AsyncFunction("listInstalledPacks") {
            val ctx = appContext.reactContext ?: return@AsyncFunction emptyList<Map<String, Any>>()
            val packsDir = File(ctx.filesDir, "audio/packs")
            MpackRegistry.listValidPacks(packsDir)
        }
    }
}
