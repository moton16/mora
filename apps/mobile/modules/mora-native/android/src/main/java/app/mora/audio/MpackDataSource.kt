@file:OptIn(UnstableApi::class)

package app.mora.audio

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.channels.FileChannel
import java.util.zip.CRC32

data class MpackHeader(
    val packId: String,
    val flags: Int,
    val entryCount: Long,
    val payloadOffset: Long,
    val payloadSize: Long
) {
    val payloadEnd: Long get() = payloadOffset + payloadSize
}

/**
 * Contract C13 `.mpack` v1 reader with LRU FileChannel pool, canonical path escape block,
 * 64-byte Little-Endian MPK1 Header + IEEE CRC-32 validation, and overflow-safe slice bounds.
 */
object MpackRegistry {
    private val PACK_ID_RE = Regex("^[a-z0-9][a-z0-9_-]{0,15}$")
    private const val MAX_OPEN_PACKS = 4

    private data class OpenPack(
        val raf: RandomAccessFile,
        val channel: FileChannel,
        val header: MpackHeader
    )

    private val lru = object : LinkedHashMap<String, OpenPack>(8, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, OpenPack>): Boolean {
            if (size > MAX_OPEN_PACKS) {
                runCatching {
                    eldest.value.channel.close()
                    eldest.value.raf.close()
                }
                return true
            }
            return false
        }
    }

    @Synchronized
    fun acquire(packsDir: File, packId: String): Pair<FileChannel, MpackHeader> {
        if (!PACK_ID_RE.matches(packId)) throw IOException("Invalid pack_id: $packId")
        lru[packId]?.let { return it.channel to it.header }

        val canonicalBase = packsDir.canonicalFile
        val target = File(canonicalBase, "$packId.mpack").canonicalFile
        if (target.parentFile != canonicalBase || !target.isFile) {
            throw IOException("Pack not found or path escape blocked: $packId")
        }

        val raf = RandomAccessFile(target, "r")
        try {
            val ch = raf.channel
            val header = readAndValidateHeader(ch, packId, target.length())
            lru[packId] = OpenPack(raf, ch, header)
            return ch to header
        } catch (t: Throwable) {
            runCatching { raf.close() }
            throw t
        }
    }

    @Synchronized
    fun listValidPacks(packsDir: File): List<Map<String, Any>> {
        if (!packsDir.exists() || !packsDir.isDirectory) return emptyList()
        val files = packsDir.listFiles { f -> f.isFile && f.name.endsWith(".mpack") } ?: return emptyList()
        val result = mutableListOf<Map<String, Any>>()
        for (f in files) {
            val stem = f.name.removeSuffix(".mpack")
            if (!PACK_ID_RE.matches(stem)) continue
            runCatching {
                val (_, hdr) = acquire(packsDir, stem)
                result.add(
                    mapOf(
                        "packId" to hdr.packId,
                        "entryCount" to hdr.entryCount,
                        "payloadSize" to hdr.payloadSize,
                        "fileSize" to f.length()
                    )
                )
            }
        }
        return result
    }

    private fun readAndValidateHeader(
        ch: FileChannel,
        expectedPackId: String,
        fileLen: Long
    ): MpackHeader {
        if (fileLen < 64L) throw IOException("mpack truncated (<64B)")
        val raw = ByteArray(64)
        val buf = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
        var n = 0
        while (n < 64) {
            val r = ch.read(buf, n.toLong())
            if (r <= 0) throw EOFException("Failed to read mpack header")
            n += r
        }
        buf.flip()
        val magic = String(raw, 0, 4, Charsets.US_ASCII)
        if (magic != "MPK1") throw IOException("Invalid mpack magic: $magic")
        val version = buf.getShort(4).toInt() and 0xFFFF
        if (version != 1) throw IOException("Unsupported mpack version: $version")
        val flags = buf.getShort(6).toInt() and 0xFFFF
        if ((flags and 0x01) == 0) {
            throw IOException("Unsupported mpack codec flags (expected Ogg Opus bit0=1): $flags")
        }
        val headerSize = buf.getInt(8).toLong() and 0xFFFFFFFFL
        if (headerSize != 64L) throw IOException("Unexpected header_size: $headerSize")
        val entryCount = buf.getInt(12).toLong() and 0xFFFFFFFFL
        val payloadOffset = buf.getLong(16)
        val payloadSize = buf.getLong(24)
        if (payloadOffset < 64L || payloadSize < 0L || payloadOffset > fileLen || payloadSize > fileLen - payloadOffset) {
            throw IOException("Corrupt mpack payload bounds")
        }
        val packIdBytes = raw.copyOfRange(32, 48)
        val packId = String(packIdBytes, Charsets.US_ASCII).trimEnd('\u0000')
        if (packId != expectedPackId) throw IOException("pack_id mismatch: $packId vs $expectedPackId")

        val storedCrc = buf.getInt(48).toLong() and 0xFFFFFFFFL
        val crc = CRC32().apply {
            update(raw, 0, 48)
            update(ByteArray(4), 0, 4)
            update(raw, 52, 12)
        }.value
        if (crc != storedCrc) throw IOException("mpack header CRC32 mismatch")

        return MpackHeader(packId, flags, entryCount, payloadOffset, payloadSize)
    }
}

class MpackDataSource(private val packsDir: File) : BaseDataSource(/* isNetwork = */ false) {
    private var currentUri: Uri? = null
    private var channel: FileChannel? = null
    private var bytesRemaining = 0L
    private var readCursor = 0L
    private var opened = false

    override fun open(dataSpec: DataSpec): Long {
        transferInitializing(dataSpec)
        val uri = dataSpec.uri
        if (uri.scheme != "mpack" || !uri.query.isNullOrEmpty() || !uri.fragment.isNullOrEmpty()) {
            throw IOException("Invalid mpack URI: $uri")
        }
        val packId = uri.host ?: throw IOException("Missing pack_id")
        val segs = uri.pathSegments
        if (segs.size != 2) throw IOException("Expected mpack://<packId>/<offset>/<length>")
        val offset = segs[0].toLongOrNull() ?: throw IOException("Invalid offset")
        val length = segs[1].toLongOrNull() ?: throw IOException("Invalid length")

        val (ch, header) = MpackRegistry.acquire(packsDir, packId)
        val payloadEnd = header.payloadEnd
        if (length <= 0L || offset < header.payloadOffset || offset > payloadEnd || length > payloadEnd - offset) {
            throw IOException("mpack slice out of bounds: offset=$offset len=$length")
        }
        if (dataSpec.position < 0L || dataSpec.position > length) {
            throw EOFException("dataSpec.position out of slice range")
        }

        readCursor = offset + dataSpec.position
        val maxAvail = length - dataSpec.position
        bytesRemaining = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
            minOf(dataSpec.length, maxAvail)
        } else {
            maxAvail
        }

        channel = ch
        currentUri = uri
        opened = true
        transferStarted(dataSpec)
        return bytesRemaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (bytesRemaining == 0L) return C.RESULT_END_OF_INPUT
        val ch = channel ?: return C.RESULT_END_OF_INPUT
        val toRead = minOf(length.toLong(), bytesRemaining).toInt()
        val bb = ByteBuffer.wrap(buffer, offset, toRead)
        val readCount = ch.read(bb, readCursor)
        if (readCount <= 0) return C.RESULT_END_OF_INPUT
        readCursor += readCount
        bytesRemaining -= readCount
        bytesTransferred(readCount)
        return readCount
    }

    override fun getUri(): Uri? = currentUri

    override fun close() {
        currentUri = null
        channel = null
        if (opened) {
            opened = false
            transferEnded()
        }
    }

    class Factory(private val packsDir: File) : DataSource.Factory {
        override fun createDataSource(): DataSource = MpackDataSource(packsDir)
    }
}
