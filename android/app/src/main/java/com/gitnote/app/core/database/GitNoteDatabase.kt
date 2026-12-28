package com.gitnote.app.core.database

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.gitnote.app.core.model.BrowsingHistoryEntry
import com.gitnote.app.core.model.CardDto
import com.gitnote.app.core.model.CollectionDto
import com.gitnote.app.core.model.ImageDto
import com.gitnote.app.core.model.PendingEvent
import com.gitnote.app.core.model.RepoDetailDto
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

data class PendingImpressionRow(
    val repoId: String,
    val position: Int,
    val rankReason: List<String>,
    val shownAt: Long,
    val sessionId: String,
)

class GitNoteDatabase(context: Context) : SQLiteOpenHelper(context.applicationContext, DB_NAME, null, DB_VERSION) {

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE cached_feeds (
                signature TEXT NOT NULL,
                repo_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                json TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (signature, repo_id)
            )
            """.trimIndent(),
        )
        db.execSQL("CREATE INDEX idx_cached_feeds_sig ON cached_feeds(signature, position)")
        db.execSQL(
            """
            CREATE TABLE cached_cards (
                repo_id TEXT PRIMARY KEY,
                json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE cached_details (
                repo_key TEXT PRIMARY KEY,
                json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE cached_collections (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL,
                json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE cached_bookmarks (
                collection_key TEXT NOT NULL,
                repo_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                json TEXT NOT NULL,
                PRIMARY KEY (collection_key, repo_id)
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE pending_events (
                client_event_id TEXT PRIMARY KEY,
                type TEXT NOT NULL,
                repo_id TEXT,
                dwell_ms INTEGER,
                source_page TEXT,
                session_id TEXT,
                ts INTEGER NOT NULL,
                retry_count INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE pending_impressions (
                session_id TEXT NOT NULL,
                repo_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                rank_reason TEXT NOT NULL,
                shown_at INTEGER NOT NULL,
                PRIMARY KEY (session_id, repo_id)
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE browsing_history (
                repo_id TEXT PRIMARY KEY,
                full_name TEXT NOT NULL,
                title_zh TEXT NOT NULL,
                tagline_zh TEXT NOT NULL,
                category TEXT NOT NULL,
                stars INTEGER NOT NULL,
                visited_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE search_history (
                query TEXT PRIMARY KEY,
                searched_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE hidden_repos (
                repo_id TEXT PRIMARY KEY,
                hidden_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE cached_meta (
                meta_key TEXT PRIMARY KEY,
                json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent(),
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Phase 2 cache is disposable; rebuild on schema change.
        db.execSQL("DROP TABLE IF EXISTS cached_feeds")
        db.execSQL("DROP TABLE IF EXISTS cached_cards")
        db.execSQL("DROP TABLE IF EXISTS cached_details")
        db.execSQL("DROP TABLE IF EXISTS cached_collections")
        db.execSQL("DROP TABLE IF EXISTS cached_bookmarks")
        db.execSQL("DROP TABLE IF EXISTS pending_events")
        db.execSQL("DROP TABLE IF EXISTS pending_impressions")
        db.execSQL("DROP TABLE IF EXISTS browsing_history")
        db.execSQL("DROP TABLE IF EXISTS search_history")
        db.execSQL("DROP TABLE IF EXISTS hidden_repos")
        db.execSQL("DROP TABLE IF EXISTS cached_meta")
        onCreate(db)
    }

    // ---- feed cache ----

    fun saveFeedPage(signature: String, items: List<CardDto>, replace: Boolean, updatedAt: Long) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            if (replace) {
                db.delete("cached_feeds", "signature = ?", arrayOf(signature))
            }
            var position = if (replace) {
                0
            } else {
                (queryLong(db, "SELECT COALESCE(MAX(position), -1) + 1 FROM cached_feeds WHERE signature = ?", arrayOf(signature)) ?: 0L).toInt()
            }
            for (item in items) {
                val values = ContentValues().apply {
                    put("signature", signature)
                    put("repo_id", item.repoId)
                    put("position", position)
                    put("json", json.encodeToString(item))
                    put("updated_at", updatedAt)
                }
                db.insertWithOnConflict("cached_feeds", null, values, SQLiteDatabase.CONFLICT_REPLACE)
                position++
            }
            if (items.isNotEmpty()) cacheCardsLocked(db, items, updatedAt)
            pruneLocked(db)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun loadFeed(signature: String): List<CardDto> {
        val db = readableDatabase
        val result = ArrayList<CardDto>()
        db.rawQuery("SELECT json FROM cached_feeds WHERE signature = ? ORDER BY position ASC", arrayOf(signature)).use { cursor ->
            while (cursor.moveToNext()) {
                decodeCard(cursor.getString(0))?.let(result::add)
            }
        }
        return result
    }

    fun cachedFeedUpdatedAt(signature: String): Long? {
        return queryLong(readableDatabase, "SELECT MAX(updated_at) FROM cached_feeds WHERE signature = ?", arrayOf(signature))
    }

    // ---- card & detail cache ----

    fun cacheCards(cards: List<CardDto>, updatedAt: Long = System.currentTimeMillis()) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            cacheCardsLocked(db, cards, updatedAt)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    private fun cacheCardsLocked(db: SQLiteDatabase, cards: List<CardDto>, updatedAt: Long) {
        for (card in cards) {
            val values = ContentValues().apply {
                put("repo_id", card.repoId)
                put("json", json.encodeToString(card))
                put("updated_at", updatedAt)
            }
            db.insertWithOnConflict("cached_cards", null, values, SQLiteDatabase.CONFLICT_REPLACE)
        }
    }

    fun loadCard(repoId: String): CardDto? {
        var result: CardDto? = null
        readableDatabase.rawQuery("SELECT json FROM cached_cards WHERE repo_id = ?", arrayOf(repoId)).use { cursor ->
            if (cursor.moveToFirst()) result = decodeCard(cursor.getString(0))
        }
        return result
    }

    fun loadCards(repoIds: Collection<String>): Map<String, CardDto> {
        if (repoIds.isEmpty()) return emptyMap()
        val result = HashMap<String, CardDto>()
        val db = readableDatabase
        repoIds.chunked(200).forEach { chunk ->
            val placeholders = chunk.joinToString(",") { "?" }
            db.rawQuery("SELECT repo_id, json FROM cached_cards WHERE repo_id IN ($placeholders)", chunk.toTypedArray()).use { cursor ->
                while (cursor.moveToNext()) {
                    decodeCard(cursor.getString(1))?.let { result[cursor.getString(0)] = it }
                }
            }
        }
        return result
    }

    fun saveDetail(repoKey: String, detail: RepoDetailDto, updatedAt: Long) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val values = ContentValues().apply {
                put("repo_key", repoKey.lowercase())
                put("json", json.encodeToString(detail))
                put("updated_at", updatedAt)
            }
            db.insertWithOnConflict("cached_details", null, values, SQLiteDatabase.CONFLICT_REPLACE)
            cacheCardsLocked(db, detail.similar, updatedAt)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun loadDetail(repoKey: String): Pair<RepoDetailDto, Long>? {
        var result: Pair<RepoDetailDto, Long>? = null
        readableDatabase.rawQuery(
            "SELECT json, updated_at FROM cached_details WHERE repo_key = ?",
            arrayOf(repoKey.lowercase()),
        ).use { cursor ->
            if (cursor.moveToFirst()) {
                runCatching { json.decodeFromString<RepoDetailDto>(cursor.getString(0)) }
                    .getOrNull()
                    ?.let { result = it to cursor.getLong(1) }
            }
        }
        return result
    }

    // ---- collections / bookmarks cache ----

    fun saveCollections(collections: List<CollectionDto>, updatedAt: Long = System.currentTimeMillis()) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("cached_collections", null, null)
            collections.forEachIndexed { index, collection ->
                val values = ContentValues().apply {
                    put("id", collection.id)
                    put("position", index)
                    put("json", json.encodeToString(collection))
                    put("updated_at", updatedAt)
                }
                db.insertWithOnConflict("cached_collections", null, values, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun loadCollections(): List<CollectionDto> {
        val result = ArrayList<CollectionDto>()
        readableDatabase.rawQuery("SELECT json FROM cached_collections ORDER BY position ASC", null).use { cursor ->
            while (cursor.moveToNext()) {
                runCatching { json.decodeFromString<CollectionDto>(cursor.getString(0)) }.getOrNull()?.let(result::add)
            }
        }
        return result
    }

    fun saveBookmarks(collectionKey: String, items: List<CardDto>, replace: Boolean) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            if (replace) {
                db.delete("cached_bookmarks", "collection_key = ?", arrayOf(collectionKey))
            }
            var position = if (replace) {
                0
            } else {
                (queryLong(db, "SELECT COALESCE(MAX(position), -1) + 1 FROM cached_bookmarks WHERE collection_key = ?", arrayOf(collectionKey)) ?: 0L).toInt()
            }
            for (item in items) {
                val values = ContentValues().apply {
                    put("collection_key", collectionKey)
                    put("repo_id", item.repoId)
                    put("position", position)
                    put("json", json.encodeToString(item))
                }
                db.insertWithOnConflict("cached_bookmarks", null, values, SQLiteDatabase.CONFLICT_REPLACE)
                position++
            }
            cacheCardsLocked(db, items, System.currentTimeMillis())
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun loadBookmarks(collectionKey: String): List<CardDto> {        val result = ArrayList<CardDto>()
        readableDatabase.rawQuery(
            "SELECT json FROM cached_bookmarks WHERE collection_key = ? ORDER BY position ASC",
            arrayOf(collectionKey),
        ).use { cursor ->
            while (cursor.moveToNext()) {
                decodeCard(cursor.getString(0))?.let(result::add)
            }
        }
        return result
    }

    fun removeCardFromBookmarkCaches(repoId: String) {
        writableDatabase.delete("cached_bookmarks", "repo_id = ?", arrayOf(repoId))
    }

    // ---- pending events ----

    fun enqueueEvent(event: PendingEvent) {
        val values = ContentValues().apply {
            put("client_event_id", event.clientEventId)
            put("type", event.type)
            put("repo_id", event.repoId)
            put("dwell_ms", event.dwellMs)
            put("source_page", event.sourcePage)
            put("session_id", event.sessionId)
            put("ts", event.ts)
            put("retry_count", event.retryCount)
        }
        writableDatabase.insertWithOnConflict("pending_events", null, values, SQLiteDatabase.CONFLICT_IGNORE)
    }

    fun pendingEvents(limit: Int = 50): List<PendingEvent> {
        val result = ArrayList<PendingEvent>()
        readableDatabase.rawQuery(
            "SELECT client_event_id, type, repo_id, dwell_ms, source_page, session_id, ts, retry_count FROM pending_events ORDER BY ts ASC LIMIT ?",
            arrayOf(limit.toString()),
        ).use { cursor ->
            while (cursor.moveToNext()) {
                result.add(
                    PendingEvent(
                        clientEventId = cursor.getString(0),
                        type = cursor.getString(1),
                        repoId = cursor.getNullableString(2),
                        dwellMs = cursor.getNullableLong(3),
                        sourcePage = cursor.getNullableString(4),
                        sessionId = cursor.getNullableString(5),
                        ts = cursor.getLong(6),
                        retryCount = cursor.getInt(7),
                    ),
                )
            }
        }
        return result
    }

    fun deleteEvents(ids: List<String>) {
        if (ids.isEmpty()) return
        val db = writableDatabase
        ids.chunked(200).forEach { chunk ->
            val placeholders = chunk.joinToString(",") { "?" }
            db.delete("pending_events", "client_event_id IN ($placeholders)", chunk.toTypedArray())
        }
    }

    fun markEventRetry(ids: List<String>) {
        if (ids.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            ids.forEach { id ->
                db.execSQL("UPDATE pending_events SET retry_count = retry_count + 1 WHERE client_event_id = ?", arrayOf(id))
            }
            db.execSQL("DELETE FROM pending_events WHERE retry_count >= 8")
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun pendingEventCount(): Int = (queryLong(readableDatabase, "SELECT COUNT(*) FROM pending_events", null) ?: 0L).toInt()

    fun pendingImpressionCount(): Int = (queryLong(readableDatabase, "SELECT COUNT(*) FROM pending_impressions", null) ?: 0L).toInt()

    // ---- pending impressions ----

    fun addPendingImpressions(rows: List<PendingImpressionRow>) {
        if (rows.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (row in rows) {
                val values = ContentValues().apply {
                    put("session_id", row.sessionId)
                    put("repo_id", row.repoId)
                    put("position", row.position)
                    put("rank_reason", row.rankReason.joinToString(","))
                    put("shown_at", row.shownAt)
                }
                db.insertWithOnConflict("pending_impressions", null, values, SQLiteDatabase.CONFLICT_REPLACE)
            }
            // Cap local buffer; impressions are best-effort and already capped server-side per day.
            db.execSQL(
                "DELETE FROM pending_impressions WHERE (session_id, repo_id) NOT IN (SELECT session_id, repo_id FROM pending_impressions ORDER BY shown_at DESC LIMIT 100)",
            )
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun pendingImpressions(limit: Int = 50): List<PendingImpressionRow> {
        val result = ArrayList<PendingImpressionRow>()
        readableDatabase.rawQuery(
            "SELECT session_id, repo_id, position, rank_reason, shown_at FROM pending_impressions ORDER BY shown_at ASC LIMIT ?",
            arrayOf(limit.toString()),
        ).use { cursor ->
            while (cursor.moveToNext()) {
                result.add(
                    PendingImpressionRow(
                        repoId = cursor.getString(1),
                        position = cursor.getInt(2),
                        rankReason = cursor.getString(3).split(",").filter { it.isNotBlank() },
                        shownAt = cursor.getLong(4),
                        sessionId = cursor.getString(0),
                    ),
                )
            }
        }
        return result
    }

    fun deletePendingImpressions(rows: List<PendingImpressionRow>) {
        if (rows.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            rows.forEach { row ->
                db.delete("pending_impressions", "session_id = ? AND repo_id = ?", arrayOf(row.sessionId, row.repoId))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun clearPendingFeedback() {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("pending_events", null, null)
            db.delete("pending_impressions", null, null)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun clearPendingImpressions() {
        writableDatabase.delete("pending_impressions", null, null)
    }

    // ---- browsing history ----

    fun upsertHistory(entry: BrowsingHistoryEntry) {
        val values = ContentValues().apply {
            put("repo_id", entry.repoId)
            put("full_name", entry.fullName)
            put("title_zh", entry.titleZh)
            put("tagline_zh", entry.taglineZh)
            put("category", entry.category)
            put("stars", entry.stars)
            put("visited_at", entry.visitedAt)
        }
        writableDatabase.insertWithOnConflict("browsing_history", null, values, SQLiteDatabase.CONFLICT_REPLACE)
        writableDatabase.execSQL(
            "DELETE FROM browsing_history WHERE repo_id NOT IN (SELECT repo_id FROM browsing_history ORDER BY visited_at DESC LIMIT 200)",
        )
    }

    fun listHistory(): List<BrowsingHistoryEntry> {
        val result = ArrayList<BrowsingHistoryEntry>()
        readableDatabase.rawQuery(
            "SELECT repo_id, full_name, title_zh, tagline_zh, category, stars, visited_at FROM browsing_history ORDER BY visited_at DESC",
            null,
        ).use { cursor ->
            while (cursor.moveToNext()) {
                result.add(
                    BrowsingHistoryEntry(
                        repoId = cursor.getString(0),
                        fullName = cursor.getString(1),
                        titleZh = cursor.getString(2),
                        taglineZh = cursor.getString(3),
                        category = cursor.getString(4),
                        stars = cursor.getLong(5),
                        visitedAt = cursor.getLong(6),
                    ),
                )
            }
        }
        return result
    }

    fun deleteHistory(repoId: String) {
        writableDatabase.delete("browsing_history", "repo_id = ?", arrayOf(repoId))
    }

    fun clearHistory() {
        writableDatabase.delete("browsing_history", null, null)
    }

    // ---- search history ----

    fun addSearchHistory(query: String, searchedAt: Long) {
        val values = ContentValues().apply {
            put("query", query)
            put("searched_at", searchedAt)
        }
        writableDatabase.insertWithOnConflict("search_history", null, values, SQLiteDatabase.CONFLICT_REPLACE)
        writableDatabase.execSQL(
            "DELETE FROM search_history WHERE query NOT IN (SELECT query FROM search_history ORDER BY searched_at DESC LIMIT 20)",
        )
    }

    fun listSearchHistory(limit: Int = 10): List<String> {
        val result = ArrayList<String>()
        readableDatabase.rawQuery("SELECT query FROM search_history ORDER BY searched_at DESC LIMIT ?", arrayOf(limit.toString())).use { cursor ->
            while (cursor.moveToNext()) result.add(cursor.getString(0))
        }
        return result
    }

    fun removeSearchHistory(query: String) {
        writableDatabase.delete("search_history", "query = ?", arrayOf(query))
    }

    fun clearSearchHistory() {
        writableDatabase.delete("search_history", null, null)
    }

    // ---- hidden repos (local "not interested") ----

    fun hideRepo(repoId: String, hiddenAt: Long = System.currentTimeMillis()) {
        val values = ContentValues().apply {
            put("repo_id", repoId)
            put("hidden_at", hiddenAt)
        }
        writableDatabase.insertWithOnConflict("hidden_repos", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun hiddenRepoIds(): Set<String> {
        val result = HashSet<String>()
        readableDatabase.rawQuery("SELECT repo_id FROM hidden_repos", null).use { cursor ->
            while (cursor.moveToNext()) result.add(cursor.getString(0))
        }
        return result
    }

    // ---- meta cache (categories, etc.) ----

    fun saveMeta(key: String, rawJson: String, updatedAt: Long = System.currentTimeMillis()) {
        val values = ContentValues().apply {
            put("meta_key", key)
            put("json", rawJson)
            put("updated_at", updatedAt)
        }
        writableDatabase.insertWithOnConflict("cached_meta", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun loadMeta(key: String): String? {
        var result: String? = null
        readableDatabase.rawQuery("SELECT json FROM cached_meta WHERE meta_key = ?", arrayOf(key)).use { cursor ->
            if (cursor.moveToFirst()) result = cursor.getString(0)
        }
        return result
    }

    // ---- maintenance ----

    fun clearCachedContent() {
        val db = writableDatabase
        db.beginTransaction()
        try {
            listOf("cached_feeds", "cached_cards", "cached_details", "cached_collections", "cached_bookmarks", "pending_impressions", "cached_meta").forEach {
                db.delete(it, null, null)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun clearAllData() {
        val db = writableDatabase
        db.beginTransaction()
        try {
            listOf(
                "cached_feeds", "cached_cards", "cached_details", "cached_collections", "cached_bookmarks",
                "pending_events", "pending_impressions", "browsing_history", "search_history", "hidden_repos", "cached_meta",
            ).forEach { db.delete(it, null, null) }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun approximateCacheBytes(): Long {
        val db = readableDatabase
        var pages = 0L
        var free = 0L
        db.rawQuery("PRAGMA page_count", null).use { if (it.moveToFirst()) pages = it.getLong(0) }
        db.rawQuery("PRAGMA freelist_count", null).use { if (it.moveToFirst()) free = it.getLong(0) }
        val pageSize = db.rawQuery("PRAGMA page_size", null).use { if (it.moveToFirst()) it.getLong(0) else 4096L }
        return ((pages - free).coerceAtLeast(0) * pageSize)
    }

    private fun pruneLocked(db: SQLiteDatabase) {
        db.execSQL(
            "DELETE FROM cached_feeds WHERE signature NOT IN (SELECT signature FROM cached_feeds GROUP BY signature ORDER BY MAX(updated_at) DESC LIMIT 12)",
        )
        db.execSQL("DELETE FROM cached_cards WHERE updated_at < ?", arrayOf((System.currentTimeMillis() - 14L * 86_400_000L).toString()))
    }

    private fun decodeCard(raw: String): CardDto? = runCatching { json.decodeFromString<CardDto>(raw) }.getOrNull()

    private fun queryLong(db: SQLiteDatabase, sql: String, args: Array<String>?): Long? {
        db.rawQuery(sql, args).use { cursor ->
            if (cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getLong(0)
        }
        return null
    }

    private fun Cursor.getNullableString(index: Int): String? = if (isNull(index)) null else getString(index)

    private fun Cursor.getNullableLong(index: Int): Long? = if (isNull(index)) null else getLong(index)

    companion object {
        private const val DB_NAME = "gitnote_cache.db"
        private const val DB_VERSION = 1
        private val json = Json {
            ignoreUnknownKeys = true
            explicitNulls = false
            encodeDefaults = true
        }
    }
}
