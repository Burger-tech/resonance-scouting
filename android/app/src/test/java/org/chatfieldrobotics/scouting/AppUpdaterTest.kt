package org.chatfieldrobotics.scouting

import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdaterTest {
    @Test fun comparesVersionsNumerically() {
        assertTrue(AppUpdater.compareVersions("1.10.0", "1.9.9") > 0)
        assertTrue(AppUpdater.compareVersions("1.1", "1.1.0") == 0)
        assertTrue(AppUpdater.compareVersions("1.0.0", "1.0.1") < 0)
        assertTrue(AppUpdater.compareVersions("2.0.0", "1.0") > 0)
    }
}
