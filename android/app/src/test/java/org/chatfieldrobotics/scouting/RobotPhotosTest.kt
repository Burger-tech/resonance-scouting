package org.chatfieldrobotics.scouting

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.ExifInterface
import android.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.Random

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class RobotPhotosTest {
    @get:Rule val folder = TemporaryFolder()

    /** Red at the top left, with [noise] on top: the more, the harder it is to compress. */
    private fun picture(width: Int, height: Int, noise: Int): Bitmap {
        val random = Random(1)
        val pixels = IntArray(width * height) {
            val n = if (noise > 0) random.nextInt(noise) else 0
            if (it % width < width / 2 && it / width < height / 2) Color.rgb(255 - n, 0, 0) else Color.rgb(n, n, 200)
        }
        return Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888)
    }

    private fun decode(data: String): Bitmap {
        assertTrue(data.startsWith("data:image/jpeg;base64,"))
        assertTrue("${data.length}", data.length <= PHOTO_LIMIT)
        val bytes = Base64.decode(data.substringAfter(','), Base64.DEFAULT)
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }

    @Test fun aCameraPhotoIsShrunkAndTurnedUpright() {
        val file = folder.newFile("robot.jpg")
        file.outputStream().use { picture(3000, 2000, 0).compress(Bitmap.CompressFormat.JPEG, 90, it) }
        ExifInterface(file.path).apply { setAttribute(ExifInterface.TAG_ORIENTATION, "${ExifInterface.ORIENTATION_ROTATE_90}"); saveAttributes() }
        val photo = decode(readRobotPhoto(file)!!)
        assertEquals(1024, photo.height)
        assertEquals(683.0, photo.width.toDouble(), 1.0)
        // The top left ends up at the top right.
        assertTrue(Color.red(photo.getPixel(photo.width - 50, 50)) > 200)
        assertTrue(Color.red(photo.getPixel(50, 50)) < 60)
    }

    @Test fun aBusyPhotoStillFits() {
        assertTrue(maxOf(decode(encodeRobotPhoto(picture(1600, 1200, 60))!!).width, 0) >= 640)
        // Pure noise never fits, and isn't sent cut off.
        val worst = encodeRobotPhoto(picture(1600, 1200, 255))
        assertTrue(worst == null || worst.length <= PHOTO_LIMIT)
        assertEquals(400, decode(encodeRobotPhoto(picture(400, 300, 0))!!).width)
    }

    @Test fun aQrCodeCarriesASmallCopy() {
        val full = encodeRobotPhoto(picture(1600, 1200, 60))!!
        val small = qrRobotPhoto(full)
        assertTrue("${small.length}", small.length <= QR_PHOTO_LIMIT && small.isNotEmpty())
        assertTrue(decode(small).width >= 240)
        assertEquals(small, qrRobotPhoto(small))
        assertEquals("", qrRobotPhoto(""))
    }

    @Test fun somethingElseIsNoPhoto() {
        assertNull(readRobotPhoto(folder.newFile("robot.jpg").apply { writeText("not a picture") }))
    }
}
