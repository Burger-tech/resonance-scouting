package org.chatfieldrobotics.scouting

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The dashboard writes these codes in web/src/lib/transfer.ts (tabletSetupCode). */
class SetupCodeTest {
    @Test fun readsTheDashboardsSetupCode() {
        assertEquals("team-9068-sync" to "a:b:c", parseSetupCode("RSTAB1:team-9068-sync:a:b:c"))
    }

    @Test fun refusesAnythingElse() {
        assertNull(parseSetupCode("RS1:m-1:0:1:abc"))
        assertNull(parseSetupCode("RSTAB1:someone:pw"))
        assertNull(parseSetupCode("RSTAB1:team-9068-sync:"))
        assertNull(parseSetupCode("https://example.com"))
    }
}
