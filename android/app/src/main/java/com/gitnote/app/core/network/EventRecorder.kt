package com.gitnote.app.core.network

import com.gitnote.app.core.database.GitNoteDatabase
import com.gitnote.app.core.database.PendingImpressionRow
import com.gitnote.app.core.model.ImpressionItemDto
import com.gitnote.app.core.model.ImpressionsRequest
import com.gitnote.app.core.model.InteractionEventDto
import com.gitnote.app.core.model.PendingEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.UUID

class EventRecorder(
    private val scope: CoroutineScope,
    private val db: GitNoteDatabase,
    private val api: ApiClient,
) {
    val sessionId: String = UUID.randomUUID().toString()

    @Volatile
    private var enabled: Boolean = false

    private val flushMutex = Mutex()
    private var scheduledFlush: Job? = null

    fun setAnalyticsEnabled(value: Boolean) {
        enabled = value
        if (!value) {
            scope.launch(Dispatchers.IO) { db.clearPendingFeedback() }
        } else {
            scheduleFlush()
        }
    }

    fun record(
        type: String,
        repoId: String,
        sourcePage: String,
        dwellMs: Long? = null,
    ) {
        if (!enabled) return
        val event = PendingEvent(
            clientEventId = "evt_${UUID.randomUUID().toString().replace("-", "")}",
            type = type,
            repoId = repoId,
            dwellMs = dwellMs,
            sourcePage = sourcePage.take(32),
            sessionId = sessionId,
            ts = System.currentTimeMillis(),
            retryCount = 0,
        )
        scope.launch(Dispatchers.IO) {
            db.enqueueEvent(event)
            scheduleFlushOnMain()
        }
    }

    fun recordImpression(repoId: String, position: Int, rankReason: List<String>) {
        if (!enabled) return
        val row = PendingImpressionRow(
            repoId = repoId,
            position = position,
            rankReason = rankReason.take(6),
            shownAt = System.currentTimeMillis(),
            sessionId = sessionId,
        )
        scope.launch(Dispatchers.IO) {
            db.addPendingImpressions(listOf(row))
            scheduleFlushOnMain()
        }
    }

    private fun scheduleFlushOnMain() {
        if (scheduledFlush?.isActive == true) return
        scheduledFlush = scope.launch {
            delay(600)
            flush()
        }
    }

    fun scheduleFlush(delayMs: Long = 600) {
        if (!enabled) return
        if (scheduledFlush?.isActive == true) return
        scheduledFlush = scope.launch {
            if (delayMs > 0) delay(delayMs)
            flush()
        }
    }

    suspend fun flush() {
        if (!enabled) return
        flushMutex.withLock {
            flushEventsLocked()
            flushImpressionsLocked()
        }
    }

    private suspend fun flushEventsLocked() {
        var batches = 0
        while (batches < 4) {
            val events = db.pendingEvents(50)
            if (events.isEmpty()) return
            val result = api.postInteractions(events.map { it.toDto() })
            when (result) {
                is ApiResult.Success -> {
                    db.deleteEvents(events.map { it.clientEventId })
                    if (events.size < 50) return
                }
                is ApiResult.HttpError -> {
                    // 4xx payload problems will never succeed; retry counter eventually discards them.
                    if (result.status == 400 || result.status == 403 || result.status == 404) {
                        db.markEventRetry(events.map { it.clientEventId })
                        if (result.status == 400) return
                    }
                    return
                }
                is ApiResult.ParseError -> {
                    db.markEventRetry(events.map { it.clientEventId })
                    return
                }
                is ApiResult.NetworkError -> return
            }
            batches++
        }
    }

    private suspend fun flushImpressionsLocked() {
        var batches = 0
        while (batches < 4) {
            val rows = db.pendingImpressions(50)
            if (rows.isEmpty()) return
            val grouped = rows.groupBy { it.sessionId }
            for ((session, sessionRows) in grouped) {
                val result = api.postImpressions(
                    ImpressionsRequest(
                        sessionId = session,
                        items = sessionRows.map {
                            ImpressionItemDto(
                                repoId = it.repoId,
                                position = it.position,
                                rankReason = it.rankReason,
                                shownAt = it.shownAt,
                                sessionId = it.sessionId,
                            )
                        },
                    ),
                )
                when (result) {
                    is ApiResult.Success -> db.deletePendingImpressions(sessionRows)
                    is ApiResult.HttpError -> if (result.status == 400 || result.status == 403 || result.status == 404) {
                        db.deletePendingImpressions(sessionRows)
                    } else {
                        return
                    }
                    is ApiResult.ParseError -> return
                    is ApiResult.NetworkError -> return
                }
            }
            if (rows.size < 50) return
            batches++
        }
    }

    private fun PendingEvent.toDto(): InteractionEventDto = InteractionEventDto(
        clientEventId = clientEventId,
        type = type,
        repoId = repoId,
        dwellMs = dwellMs,
        sourcePage = sourcePage,
        sessionId = sessionId,
        ts = ts,
    )
}
