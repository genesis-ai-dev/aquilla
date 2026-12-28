import path from "node:path"
import { fileURLToPath } from "node:url"
import type { Page } from "@playwright/test"

const PLAYER_API = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/youtube-iframe-api.js",
)

/** Every host a YouTube embed loads from: the player, its pictures, its media. */
const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|ytimg\.com|googlevideo\.com|ggpht\.com)$/

/**
 * Plays a linked YouTube film from a fixture instead of from YouTube.
 *
 * The app's own `<youtube-video>` element still loads and drives a player; the
 * player it gets is `e2e/fixtures/youtube-iframe-api.js`. Any other request to
 * a YouTube host is refused, so a spec that calls this passes or fails the same
 * way with or without a route to YouTube (AQU-2546: a push gate that needed
 * live playback failed every push from a network that blocks the media host).
 */
export async function playYouTubeFromFixture(page: Page): Promise<void> {
  await page.route((url) => YOUTUBE_HOSTS.test(url.hostname), async (route) => {
    const { pathname } = new URL(route.request().url())
    if (pathname === "/iframe_api") {
      await route.fulfill({ path: PLAYER_API, contentType: "text/javascript" })
    } else if (pathname.startsWith("/embed/")) {
      await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>YouTube player fixture</title>" })
    } else {
      await route.abort()
    }
  })
}
