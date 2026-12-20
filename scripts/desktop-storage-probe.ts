import { probeStorage } from "./lib/desktop-bundle-storage"

const env = process.env
await probeStorage(env.CLOUDFLARE_ACCOUNT_ID ?? "", env.DESKTOP_R2_TEST_ACCESS_KEY_ID ?? "",
  env.DESKTOP_R2_TEST_SECRET_ACCESS_KEY ?? "", env.DESKTOP_R2_TEST_BUCKET ?? "")
console.log("Conditional creation, replacement, stale write rejection, competing publishers and cleanup passed")
