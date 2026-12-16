package pro.skinnyc.relay

import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ParityTest {
    private val models = listOf(
        json("id" to "claude-opus-5-5", "name" to "Opus 5.5", "description" to "Most capable"),
        json("id" to "claude-haiku-5-5", "name" to "Haiku 5.5", "description" to "Fast and cheap"),
    )

    @Test fun pickerFiltersByNameIdAndDescription() {
        assertEquals(2, filterChoices(models, " ").size)
        assertEquals(listOf("claude-opus-5-5"), filterChoices(models, "opus").map { it.str("id") })
        assertEquals(listOf("claude-haiku-5-5"), filterChoices(models, "CHEAP").map { it.str("id") })
        assertTrue(filterChoices(models, "gpt").isEmpty())
    }

    @Test fun pickerOffersFreeTextOnlyForNewValues() {
        assertEquals("my-model", customChoice(models, "  my-model "))
        assertNull(customChoice(models, "claude-opus-5-5"))
        assertNull(customChoice(models, "   "))
    }

    @Test fun parsesProviderUsageDefensively() {
        val body = JSONObject("""{"providers":[
          {"id":"claude","name":"Claude","ok":true,"plan":"Max","fetchedAt":"2026-12-15T10:05:00Z",
           "windows":[{"label":"5-hour","usedPercent":72.5,"resetsAt":"2026-12-15T12:00:00Z"}],"balances":[]},
          {"id":"zai","name":"Z.AI","ok":false,"error":"Not signed in","fetchedAt":"2026-12-15T10:01:00Z","windows":[],
           "balances":[{"label":"Balance","value":"$4.20"}]}]}""")
        val cards = parseProviderUsage(body)
        assertEquals(listOf("claude", "zai"), cards.map { it.id })
        assertEquals(72.5, cards[0].windows[0].usedPercent, 0.0)
        assertEquals("Not signed in", cards[1].error)
        assertEquals("$4.20", cards[1].balances[0].value)
        assertEquals(Instant.parse("2026-12-15T10:01:00Z"), usageUpdatedAt(cards))
        assertTrue(parseProviderUsage(JSONObject()).isEmpty())
    }

    @Test fun usageToneMatchesWebThresholds() {
        assertEquals("low", usageTone(69.9))
        assertEquals("mid", usageTone(70.0))
        assertEquals("mid", usageTone(89.9))
        assertEquals("high", usageTone(90.0))
    }

    @Test fun resetsInWording() {
        val now = Instant.parse("2026-12-15T10:00:00Z").toEpochMilli()
        assertEquals("resetting now", resetsIn("2026-12-15T09:59:00Z", now))
        assertEquals("resets in 42m", resetsIn("2026-12-15T10:42:00Z", now))
        assertEquals("resets in 3h 5m", resetsIn("2026-12-15T13:05:00Z", now))
        assertEquals("resets Fri, Dec 18", resetsIn("2026-12-18T10:00:00Z", now, ZoneOffset.UTC, Locale.US))
        assertEquals("", resetsIn("not a date", now))
    }

    @Test fun restartDraftResumesOnlyUuidClaudeAndCodexSessions() {
        val id = "0f8fad5b-d9cb-469f-a165-70867728950e"
        val claude = restartDraft(Session(json("id" to "s1", "harness" to "claude", "nativeSessionId" to id, "cwd" to "/w", "relayName" to "Fix")), "r1")
        assertEquals("r1", claude.str("requestId"))
        assertEquals("/w", claude.str("cwd"))
        assertEquals("Fix", claude.str("name"))
        assertEquals("claude", claude.str("resumeHarness"))
        assertEquals(id, claude.str("resume"))
        assertTrue(claude.optBoolean("resumeOn"))
        val dsh = restartDraft(Session(json("id" to "s2", "harness" to "dsh", "nativeSessionId" to id)))
        assertEquals("dsh", dsh.str("resumeHarness"))
        assertFalse(dsh.has("resume"))
        assertFalse(dsh.has("resumeOn"))
        val unbound = restartDraft(Session(json("id" to "s3", "harness" to "codex", "nativeSessionId" to "unbound:x")))
        assertFalse(unbound.has("resume"))
        val agampo = restartDraft(Session(json("id" to "s4", "harness" to "pi", "nativeSessionId" to "/a/sessions/--w--/2026-12-16T05-47-05-606Z_$id.jsonl")))
        assertEquals(id, agampo.str("resume"))
        assertTrue(agampo.optBoolean("resumeOn"))
    }

    @Test fun restartableMatchesWeb() {
        fun s(vararg v: Pair<String, Any?>) = Session(json("id" to "s", *v))
        assertFalse(s("canManage" to false, "archived" to true).restartable)
        assertFalse(s("canManage" to true, "connected" to true, "status" to "idle").restartable)
        assertTrue(s("canManage" to true, "connected" to false).restartable)
        assertTrue(s("canManage" to true, "connected" to true, "archived" to true).restartable)
        assertTrue(s("canManage" to true, "connected" to true, "status" to "ended").restartable)
    }

    @Test fun updaterNeverDowngrades() {
        val sha = "a".repeat(64)
        val update = parseUpdate(json("versionCode" to 44, "versionName" to "0.1.43", "sha256" to sha, "size" to 10))
        assertNotNull(update)
        assertTrue(shouldInstall(43, update))
        assertFalse(shouldInstall(44, update))
        assertFalse(shouldInstall(45, update))
        assertFalse(shouldInstall(1, null))
    }

    @Test fun updaterRejectsIncompleteManifests() {
        val sha = "b".repeat(64)
        assertNull(parseUpdate(json("versionCode" to 0, "sha256" to sha, "size" to 10)))
        assertNull(parseUpdate(json("versionCode" to 5, "sha256" to "xyz", "size" to 10)))
        assertNull(parseUpdate(json("versionCode" to 5, "sha256" to sha, "size" to 0)))
        assertEquals("build 5", parseUpdate(json("versionCode" to 5, "sha256" to sha.uppercase(), "size" to 1))?.versionName)
    }

    @Test fun sha256MatchesKnownDigest() {
        val f = File.createTempFile("relay", ".apk")
        try {
            f.writeText("abc")
            assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256Of(f))
        } finally { f.delete() }
    }
}
