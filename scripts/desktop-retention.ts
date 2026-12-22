import { execFileSync } from "node:child_process"
import { createPublicKey } from "node:crypto"
import { DESKTOP_BUNDLE_BUCKET } from "./lib/desktop-bundle"
import { desktopStorage } from "./lib/desktop-bundle-storage"
import { inventory, retainDesktop } from "./lib/desktop-retention"

const mode = process.env.DESKTOP_RETENTION_MODE
const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? ""
const id = process.env.DESKTOP_R2_ACCESS_KEY_ID ?? ""
const secret = process.env.DESKTOP_R2_SECRET_ACCESS_KEY ?? ""
const key = process.env.AQUILLA_BUNDLE_PUBKEY?.trim() ?? ""
if (!/^[a-f0-9]{64}$/i.test(key) || (mode !== "report" && mode !== "apply") ||
    (mode === "apply" && (process.env.GITHUB_ACTIONS !== "true" ||
      process.env.GITHUB_WORKFLOW_REF !== "genesis-ai-dev/aquilla/.github/workflows/release-deploy.yml@refs/heads/dev"))) {
  throw new Error("Expected desktop public key and authorized retention mode")
}
const store = desktopStorage(account, id, secret)
const publicKey = createPublicKey({ key: Buffer.from("302a300506032b6570032100" + key, "hex"), format: "der", type: "spki" })
const list = () => inventory(async token => JSON.parse(execFileSync("aws", [
  "s3api", "list-objects-v2", "--no-paginate", "--output", "json", "--region", "auto",
  "--endpoint-url", `https://${account}.r2.cloudflarestorage.com`, "--bucket", DESKTOP_BUNDLE_BUCKET,
  "--prefix", "production/", ...(token ? ["--continuation-token", token] : []),
], { encoding: "utf8", timeout: 60_000, maxBuffer: 4194304,
  env: { PATH: process.env.PATH, AWS_ACCESS_KEY_ID: id, AWS_SECRET_ACCESS_KEY: secret, AWS_PAGER: "" },
})))
const report = await retainDesktop(store, list, publicKey, mode === "apply")
if (report.incomplete.length) {
  console.warn("::warning::Desktop deletions paused for incomplete releases " + report.incomplete.join(", "))
}
console.log(JSON.stringify(report))
