package org.chatfieldrobotics.scouting

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.chatfieldrobotics.scouting.data.HttpException
import org.chatfieldrobotics.scouting.data.SelfHosted
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.net.InetSocketAddress

/** Discovery against a fake install: the dashboard (config.json + /couchdb proxy) and CouchDB itself. */
class SelfHostedDiscoveryTest {
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val base get() = "127.0.0.1:${server.address.port}"
    private var routes: Map<String, Pair<Int, String>> = emptyMap()

    init {
        server.createContext("/") { ex ->
            val (status, body) = routes[ex.requestURI.path] ?: (404 to """{"error":"not_found"}""")
            val bytes = body.toByteArray()
            ex.responseHeaders.add("Content-Type", "application/json")
            ex.sendResponseHeaders(status, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
    }

    @After fun stop() = server.stop(0)

    @Test fun findsTheDatabaseThroughTheDashboard() = runBlocking {
        routes = mapOf(
            "/config.json" to (200 to """{ "mode": "local", "couchUrl": "/couchdb", "db": "scouting", "teamNumber": "9068" }"""),
            "/couchdb/scouting" to (200 to """{"db_name":"scouting"}"""),
        )
        val found = SelfHosted.discover(base)
        assertEquals("http://$base/couchdb", found.couchUrl)
        assertEquals("scouting", found.db)
        assertEquals("9068", found.teamNumber)
    }

    @Test fun findsCouchDbDirectly() = runBlocking {
        routes = mapOf(
            "/" to (200 to """{"couchdb":"Welcome","version":"3.5.0"}"""),
            "/scouting" to (200 to """{"db_name":"scouting"}"""),
        )
        val found = SelfHosted.discover("http://$base/")
        assertEquals("http://$base", found.couchUrl)
        assertEquals("scouting", found.db)
    }

    @Test fun explainsAMissingDatabase() = runBlocking {
        routes = mapOf("/" to (200 to """{"couchdb":"Welcome"}"""))
        try {
            SelfHosted.discover(base)
            fail("expected an error")
        } catch (e: HttpException) {
            assertTrue(e.message!!.contains("no \"scouting\" database"))
        }
    }
}
