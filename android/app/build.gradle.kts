plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "org.chatfieldrobotics.scouting"
    compileSdk {
        version = release(36) {
            minorApiLevel = 1
        }
    }

    defaultConfig {
        applicationId = "org.chatfieldrobotics.scouting"
        minSdk = 24
        targetSdk = 36
        // CI passes -PappVersion=1.2.3 from the release tag. versionCode is derived so
        // every tagged release is an upgrade over the previous one.
        val appVersion = (project.findProperty("appVersion") as String?) ?: "1.0.0"
        val parts = appVersion.split('.').map { it.toIntOrNull() ?: 0 } + listOf(0, 0, 0)
        versionCode = parts[0] * 10000 + parts[1] * 100 + parts[2]
        versionName = appVersion

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        // Release key: same keystore everywhere so GitHub releases can update tablets
        // in place. CI supplies it via env vars; locally it falls back to the debug key.
        create("release") {
            val ks = System.getenv("RELEASE_KEYSTORE")
            if (ks != null) {
                storeFile = file(ks)
                storePassword = System.getenv("RELEASE_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("RELEASE_KEY_ALIAS")
                keyPassword = System.getenv("RELEASE_KEY_PASSWORD")
            } else {
                val debug = signingConfigs.getByName("debug")
                storeFile = debug.storeFile
                storePassword = debug.storePassword
                keyAlias = debug.keyAlias
                keyPassword = debug.keyPassword
            }
        }
    }

    buildTypes {
        debug {
            // Keep debug builds unobfuscated for fast iteration, but release is
            // fully shrunk so the tablets run a small, optimized APK.
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    testOptions {
        unitTests {
            // Robolectric (screenshot tests) needs the merged resources.
            isIncludeAndroidResources = true
            all { test ->
                // ./gradlew testDebugUnitTest --tests '*Screenshots*' -Pscreenshots=/some/dir
                // renders every screen to PNGs there; without it those tests are skipped.
                val shots = project.findProperty("screenshots")
                if (shots == null) test.exclude("**/ScreenshotsTest*")
                test.systemProperty("screenshots", shots ?: "")
                test.systemProperty("robolectric.pixelCopyRenderMode", "hardware")
            }
        }
    }
    buildFeatures {
        compose = true
        buildConfig = false
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
            excludes += "/META-INF/LICENSE.md" // This fixes your specific error!
            excludes += "/META-INF/LICENSE.txt"
            excludes += "/META-INF/NOTICE.md"
        }

    }
}
dependencies {
    implementation(libs.androidx.core.ktx)
    implementation("com.google.zxing:core:3.5.3")
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation("androidx.compose.material:material-icons-core")
    implementation(libs.androidx.compose.foundation.layout)
    implementation(libs.androidx.material3)
    implementation("androidx.profileinstaller:profileinstaller:1.4.1")
    testImplementation(libs.junit)
    // Real org.json for unit tests (android.jar only has stubs).
    testImplementation("org.json:json:20250517")
    // Screenshot tests render Compose on the JVM (Robolectric native graphics).
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("androidx.compose.ui:ui-test-junit4:1.10.5")
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation("androidx.compose.ui:ui-test-manifest:1.10.5")
    implementation("androidx.navigation:navigation-compose:2.9.7")
    implementation("androidx.datastore:datastore-preferences:1.2.1")
    // Custom Tabs for Google/GitHub sign-in.
    implementation("androidx.browser:browser:1.8.0")

}
