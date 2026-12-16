// Emails a signed license key for every new paid Polar order. Runs every 15 min in Actions.
// Does nothing (exit 0) until POLAR_TOKEN is configured. Logs never contain names or emails.
//
// Secrets:   SOVEREIGN_SIGNING_KEY → SIGNING_KEY, POLAR_TOKEN (organization token, scope orders:read),
//            SMTP_USER, SMTP_PASS (e.g. a Gmail address + app password)
// Variables: POLAR_PRODUCT_STARTER, POLAR_PRODUCT_PLUS, POLAR_PRODUCT_PRO (product UUIDs),
//            SMTP_HOST (default smtp.gmail.com), SMTP_PORT (465), MAIL_FROM (default SMTP_USER),
//            POLAR_API (default https://api.polar.sh/v1; sandbox: https://sandbox-api.polar.sh/v1)
// State:     STATE_FILE: one sha256(order id) per line, committed to the `state` branch by the workflow.
import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto"
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import nodemailer from "nodemailer"

const env = process.env
if (!env.POLAR_TOKEN) {
  console.log("POLAR_TOKEN not set: paid-order emails are off")
  process.exit(0)
}
const API = (env.POLAR_API || "https://api.polar.sh/v1").replace(/\/$/, "")
const STATE = env.STATE_FILE || "fulfilled.txt"
const tiers = Object.fromEntries(
  [["starter", env.POLAR_PRODUCT_STARTER], ["plus", env.POLAR_PRODUCT_PLUS], ["pro", env.POLAR_PRODUCT_PRO]]
    .filter(([, id]) => id).map(([t, id]) => [id.trim(), t]),
)
if (!Object.keys(tiers).length) throw new Error("set POLAR_PRODUCT_STARTER/PLUS/PRO variables")
const signingKey = createPrivateKey(env.SIGNING_KEY)
const done = new Set(existsSync(STATE) ? readFileSync(STATE, "utf8").split("\n").filter(Boolean) : [])
const hash = (id) => createHash("sha256").update(String(id)).digest("hex")

const mailer = env.SMTP_HOST === "test"
  ? nodemailer.createTransport({ jsonTransport: true })
  : nodemailer.createTransport({
      host: env.SMTP_HOST || "smtp.gmail.com",
      port: Number(env.SMTP_PORT || 465),
      secure: Number(env.SMTP_PORT || 465) === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    })

async function paidOrders() {
  // Look back 7 days; the state file stops repeats. Older orders are never re-mailed.
  const since = new Date(Date.now() - 7 * 864e5).toISOString()
  const out = []
  for (let page = 1; ; page++) {
    const q = new URLSearchParams({ status: "paid", created_after: since, limit: "100", page: String(page), sorting: "created_at" })
    for (const id of Object.keys(tiers)) q.append("product_id", id)
    const r = await fetch(`${API}/orders/?${q}`, { headers: { authorization: `Bearer ${env.POLAR_TOKEN}`, accept: "application/json" } })
    if (!r.ok) throw new Error(`Polar orders: HTTP ${r.status}`)
    const body = await r.json()
    out.push(...body.items)
    if (page >= (body.pagination?.max_page ?? 1)) break
  }
  return out
}

function licenseKey(tier, name, orderId) {
  const payload = { v: 1, product: "sovereign-v1", tier, id: randomUUID(), name, order: `POLAR-${orderId}`, issued: new Date().toISOString().slice(0, 10) }
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
  return { key: `SOV1-${body}.${sign(null, Buffer.from(body), signingKey).toString("base64url")}`, id: payload.id }
}

const site = `https://github.com/${env.GITHUB_REPOSITORY || "aaravmarfatia-png/sovereign-app"}`
let sent = 0, failed = 0
for (const order of await paidOrders()) {
  const h = hash(order.id)
  if (done.has(h)) continue
  const tier = tiers[order.product_id]
  const email = order.customer?.email
  if (!tier || !email) { console.log(`skip ${h.slice(0, 8)}: ${!tier ? "unknown product" : "no email"}`); continue }
  const name = (order.customer?.name || order.billing_name || email.split("@")[0]).replace(/[^\p{L}\p{N} ._'-]/gu, "").slice(0, 60) || "Sovereign customer"
  const { key, id } = licenseKey(tier, name, order.id)
  const Tier = tier[0].toUpperCase() + tier.slice(1)
  // One bad address must not block every order after it: log, skip, retry next run.
  try {
  await mailer.sendMail({
    from: env.MAIL_FROM || env.SMTP_USER,
    to: email,
    subject: `Your Sovereign ${Tier} license key`,
    text: [
      `Hi ${name},`,
      "",
      `Thanks for buying Sovereign ${Tier}! Here is your license key:`,
      "",
      key,
      "",
      "To activate it:",
      `1. Download Sovereign: ${site}/releases/latest`,
      "2. Open Settings → License, paste the key and press Activate.",
      "",
      `Install help (the app isn't code-signed yet): ${site}/blob/main/INSTALL.md`,
      "",
      "The key works offline and never expires. Keep this email.",
      "To upgrade later, buy the higher tier and paste the new key.",
      "",
      "Questions? Just reply to this email.",
    ].join("\n"),
  })
  } catch (e) {
    failed++
    console.log(`FAILED order ${h.slice(0, 8)}: ${e.code ?? e.name}`) // no message: it may echo the address
    continue
  }
  appendFileSync(STATE, h + "\n")
  done.add(h)
  sent++
  console.log(`sent ${Tier} key ${id.slice(0, 8)} for order ${h.slice(0, 8)}`)
}
console.log(`done: ${sent} new key(s), ${failed} failed`)
if (failed) process.exit(1) // red run = you get GitHub's failure email
