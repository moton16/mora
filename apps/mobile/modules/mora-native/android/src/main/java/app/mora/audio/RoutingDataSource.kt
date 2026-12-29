@file:OptIn(UnstableApi::class)

package app.mora.audio

import android.net.Uri
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener

/**
 * Routes `mpack://` URIs to zero-extraction [MpackDataSource] and `file://`/`https://`
 * URIs (local tts-cache or LAN/Azure clips) to Media3's [DefaultDataSource].
 */
class RoutingDataSource(
    private val mpackDs: DataSource,
    private val defaultDs: DataSource
) : DataSource {
    private var active: DataSource? = null

    override fun addTransferListener(transferListener: TransferListener) {
        mpackDs.addTransferListener(transferListener)
        defaultDs.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        val target = if (dataSpec.uri.scheme == "mpack") mpackDs else defaultDs
        active = target
        return target.open(dataSpec)
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        return active?.read(buffer, offset, length) ?: -1
    }

    override fun getUri(): Uri? = active?.uri

    override fun getResponseHeaders(): Map<String, List<String>> {
        return active?.responseHeaders ?: emptyMap()
    }

    override fun close() {
        try {
            active?.close()
        } finally {
            active = null
        }
    }
}
