// Answers a "Free beta key" issue with a signed Sovereign Pro key, then closes it.
// Runs in GitHub Actions only. Inputs come from environment variables (never interpolated into shell).
//   SIGNING_KEY    Ed25519 private key (PEM), from the repo secret
//   GITHUB_TOKEN   to comment/label/close
//   BETA_KEY_LIMIT max keys to hand out (repo variable, default 500)
//   BETA_ENDS      YYYY-MM-DD after which no more free keys (repo variable, optional)
import { createPrivateKey, randomUUID, sign } from "node:crypto"

const { GITHUB_TOKEN, GITHUB_REPOSITORY, ISSUE_NUMBER, ISSUE_BODY = "", AUTHOR, SIGNING_KEY } = process.env
const LIMIT = Number(process.env.BETA_KEY_LIMIT || 500)
const ENDS = process.env.BETA_ENDS || ""
const SENT = "key-sent"
const api = async (path, init = {}) => {
  const r = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json" },
  })
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${await r.text()}`)
  return r.status === 204 ? null : r.json()
}
const reply = async (text, labels = []) => {
  await api(`/issues/${ISSUE_NUMBER}/comments`, { method: "POST", body: JSON.stringify({ body: text }) })
  if (labels.length) await api(`/issues/${ISSUE_NUMBER}/labels`, { method: "POST", body: JSON.stringify({ labels }) })
  await api(`/issues/${ISSUE_NUMBER}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) })
}

// Every issue that already got a key (paged).
const sent = []
for (let page = 1; ; page++) {
  const batch = await api(`/issues?labels=${SENT}&state=all&per_page=100&page=${page}`)
  sent.push(...batch)
  if (batch.length < 100) break
}
const today = new Date().toISOString().slice(0, 10)
if ((ENDS && today > ENDS) || sent.length >= LIMIT) {
  await reply(`Thanks for your interest! The free beta is full, so keys aren't handed out here any more. Sovereign is still free to try for 14 days. Download it from the [latest release](https://github.com/${GITHUB_REPOSITORY}/releases/latest).`)
  process.exit(0)
}
const mine = sent.find((i) => i.user?.login === AUTHOR)
if (mine) {
  await reply(`You already have a beta key in #${mine.number}. One per person, thanks!`)
  process.exit(0)
}

// Issue-form answer under "### Name to show…"; keep it plain and short.
const m = ISSUE_BODY.match(/###[^\n]*Name[^\n]*\n+([^\n#]+)/)
let name = (m?.[1] ?? "").replace(/[^\p{L}\p{N} ._'-]/gu, "").trim().slice(0, 40)
if (!name || name === "_No response_") name = `beta tester ${AUTHOR}`.slice(0, 40)

const payload = { v: 1, product: "sovereign-v1", tier: "pro", id: randomUUID(), name, order: `BETA-GH-${ISSUE_NUMBER}`, issued: today }
const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
const sig = sign(null, Buffer.from(body), createPrivateKey(SIGNING_KEY)).toString("base64url")
const key = `SOV1-${body}.${sig}`

await reply(
  [
    `Here's your free **Pro** beta license, ${name}. Thanks for testing! 🎉`,
    "",
    "```",
    key,
    "```",
    "",
    `1. Install Sovereign from the [latest release](https://github.com/${GITHUB_REPOSITORY}/releases/latest) ([help opening it](https://github.com/${GITHUB_REPOSITORY}/blob/main/INSTALL.md)).`,
    "2. Open **Settings → License**, paste the key, press Activate.",
    "",
    `Bugs or ideas? [Open an issue](https://github.com/${GITHUB_REPOSITORY}/issues/new?template=bug.yml). It really helps.`,
  ].join("\n"),
  [SENT],
)
console.log(`issued key ${payload.id} for issue #${ISSUE_NUMBER}`)
