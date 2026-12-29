@file:OptIn(UnstableApi::class)

package app.mora.audio

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ConcatenatingMediaSource2
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SilenceMediaSource
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import java.io.File

data class WalkmanTrackSpec(
    val wordId: String,
    val wordUri: String,
    val exampleUri: String?,
    val title: String,
    val subtitle: String
)

data class WalkmanConfig(
    val pauseAfterWordMs: Long = 1200L,
    val pauseAfterItemMs: Long = 1800L,
    val repeatAll: Boolean = true
)

/**
 * In-process command bridge between MoraAudioModule and MoraPlaybackService.
 * Guarantees ConcatenatingMediaSource2 + SilenceMediaSource are constructed inside
 * the MediaSessionService process without crossing Binder boundaries.
 */
object MoraPlaybackBridge {
    @Volatile
    private var serviceInstance: MoraPlaybackService? = null

    @Volatile
    private var pendingTracks: List<WalkmanTrackSpec>? = null

    @Volatile
    private var pendingConfig: WalkmanConfig = WalkmanConfig()

    private val mainHandler = Handler(Looper.getMainLooper())

    fun attach(service: MoraPlaybackService) {
        serviceInstance = service
        val queued = pendingTracks
        if (queued != null) {
            pendingTracks = null
            service.applyWalkmanQueue(queued, pendingConfig)
        }
    }

    fun detach(service: MoraPlaybackService) {
        if (serviceInstance === service) {
            serviceInstance = null
        }
    }

    fun submitWalkmanQueue(tracks: List<WalkmanTrackSpec>, config: WalkmanConfig) {
        pendingConfig = config
        val svc = serviceInstance
        if (svc != null) {
            mainHandler.post { svc.applyWalkmanQueue(tracks, config) }
        } else {
            pendingTracks = tracks
        }
    }

    fun dispatchPlayerAction(block: (ExoPlayer) -> Unit) {
        val svc = serviceInstance ?: return
        mainHandler.post { svc.withPlayer(block) }
    }
}

class MoraPlaybackService : MediaSessionService() {
    private var mediaSession: MediaSession? = null
    private lateinit var player: ExoPlayer
    private lateinit var mediaSourceFactory: DefaultMediaSourceFactory

    override fun onCreate() {
        super.onCreate()
        val packsDir = File(filesDir, "audio/packs")
        val defaultFactory = DefaultDataSource.Factory(this)
        val mpackFactory = MpackDataSource.Factory(packsDir)

        val routingFactory = DataSource.Factory {
            RoutingDataSource(mpackFactory.createDataSource(), defaultFactory.createDataSource())
        }
        mediaSourceFactory = DefaultMediaSourceFactory(this).setDataSourceFactory(routingFactory)

        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
            .build()

        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(mediaSourceFactory)
            .setAudioAttributes(audioAttrs, /* handleAudioFocus = */ true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build()

        mediaSession = MediaSession.Builder(this, player).build()
        MoraPlaybackBridge.attach(this)
    }

    fun withPlayer(block: (ExoPlayer) -> Unit) {
        if (::player.isInitialized) {
            block(player)
        }
    }

    fun applyWalkmanQueue(tracks: List<WalkmanTrackSpec>, config: WalkmanConfig) {
        if (!::player.isInitialized) return
        val sources = tracks.map { track ->
            buildWordPlaybackSource(
                wordId = track.wordId,
                wordUri = Uri.parse(track.wordUri),
                exampleUri = track.exampleUri?.let { Uri.parse(it) },
                pauseAfterWordMs = config.pauseAfterWordMs,
                pauseAfterItemMs = config.pauseAfterItemMs,
                title = track.title,
                subtitle = track.subtitle
            )
        }
        player.stop()
        player.clearMediaItems()
        player.repeatMode = if (config.repeatAll) Player.REPEAT_MODE_ALL else Player.REPEAT_MODE_OFF
        if (sources.isNotEmpty()) {
            player.setMediaSources(sources)
            player.prepare()
            player.play()
        }
    }

    private fun buildWordPlaybackSource(
        wordId: String,
        wordUri: Uri,
        exampleUri: Uri?,
        pauseAfterWordMs: Long,
        pauseAfterItemMs: Long,
        title: String,
        subtitle: String
    ): MediaSource = ConcatenatingMediaSource2.Builder().apply {
        val meta = MediaMetadata.Builder()
            .setTitle(title)
            .setArtist(subtitle)
            .build()
        setMediaItem(
            MediaItem.Builder()
                .setMediaId(wordId)
                .setMediaMetadata(meta)
                .build()
        )
        val wordItem = MediaItem.Builder()
            .setUri(wordUri)
            .setMimeType(MimeTypes.AUDIO_OGG)
            .build()
        add(mediaSourceFactory.createMediaSource(wordItem), 1_500L)

        if (pauseAfterWordMs > 0L) {
            // Media3 SilenceMediaSource takes microseconds (durationUs)
            add(SilenceMediaSource(pauseAfterWordMs * 1_000L))
        }
        if (exampleUri != null) {
            val exItem = MediaItem.Builder()
                .setUri(exampleUri)
                .setMimeType(MimeTypes.AUDIO_OGG)
                .build()
            add(mediaSourceFactory.createMediaSource(exItem), 3_500L)
        }
        if (pauseAfterItemMs > 0L) {
            add(SilenceMediaSource(pauseAfterItemMs * 1_000L))
        }
    }.build()

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        pauseAllPlayersAndStopSelf()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        MoraPlaybackBridge.detach(this)
        mediaSession?.run {
            player.release()
            release()
            mediaSession = null
        }
        super.onDestroy()
    }
}
