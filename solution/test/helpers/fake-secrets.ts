// Fake secrets for tests. They are assembled at runtime, so no literal in this repo looks like a real
// key: the hackathon ./check (and GitHub push protection) scan committed files for secret shapes.

let seed = 1;
function rand(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const UPPER_NUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
function chars(n: number, alphabet = ALNUM): string {
  let s = "";
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
  return s;
}
const j = (...parts: string[]) => parts.join("");

export type FakeSecret = { kind: string; value: string };

export function fakeSecrets(): FakeSecret[] {
  seed = 42;
  return [
    { kind: "anthropic", value: j("sk", "-ant-", "api03-", chars(40)) },
    { kind: "openai", value: j("sk", "-proj-", chars(48)) },
    { kind: "github classic", value: j("gh", "p_", chars(36)) },
    { kind: "github fine-grained", value: j("github", "_pat_", chars(22), "_", chars(40)) },
    { kind: "npm", value: j("np", "m_", chars(36)) },
    { kind: "aws key id", value: j("AK", "IA", chars(16, UPPER_NUM)) },
    { kind: "slack", value: j("xo", "xb-", chars(12, "0123456789"), "-", chars(24)) },
    { kind: "stripe", value: j("sk", "_live_", chars(24)) },
    { kind: "google", value: j("AI", "za", chars(35)) },
    { kind: "jwt", value: j("ey", "J", chars(20), ".", "ey", "J", chars(30), ".", chars(43)) },
    { kind: "gitlab", value: j("gl", "pat-", chars(20)) },
    { kind: "twilio", value: j("S", "K", chars(32, "0123456789abcdef")) },
    { kind: "random high-entropy", value: chars(40) },
  ];
}

export function fakePrivateKey(): string {
  seed = 7;
  const head = j("-----BEGIN ", "RSA PRIVATE", " KEY-----");
  const tail = j("-----END ", "RSA PRIVATE", " KEY-----");
  return `${head}\n${chars(64)}\n${chars(64)}\n${tail}`;
}

/** A secret with no recognisable shape: only the project's .env can identify it. */
export function shapelessSecret(): string {
  return j("correct", "-horse-", "battery-", "staple-", "42");
}

/** Shorter secrets in the forms people actually write them; each must lose `value`. */
export function secretForms(): { form: string; value: string }[] {
  seed = 99;
  const pw = j("Sup3r", chars(6), "!");
  const hex32 = chars(32, "0123456789abcdef");
  const hex40 = chars(40, "0123456789abcdef");
  const hex64 = chars(64, "0123456789abcdef");
  return [
    { form: `SECRET_KEY = '${pw}'`, value: pw },
    { form: `DB_PASS=${pw}`, value: pw },
    { form: `DB_PASSWORD_PROD=${pw}`, value: pw },
    { form: `secret_key_base: ${chars(30)}`, value: "" },
    { form: `passphrase=${pw}`, value: pw },
    { form: `the db password is ${pw}`, value: pw },
    { form: `mysql -u root -p${pw} app`, value: pw },
    { form: `curl -u admin:${pw} https://example.com`, value: pw },
    { form: `sshpass -p ${pw} ssh host`, value: pw },
    { form: `deploy --password=${pw}`, value: pw },
    { form: ["postgres://", ":", pw, "@db.internal/app"].join(""), value: pw },
    { form: `Authorization: token ${hex40}`, value: hex40 },
    { form: ["Bearer ", "abc123", chars(8)].join(""), value: "" },
    { form: `api key ${hex32}`, value: hex32 },
    { form: `signing secret: ${hex64}`, value: hex64 },
    { form: `use ${hex64} for the webhook`, value: hex64 },
  ].map((f) => (f.value ? f : { ...f, value: f.form.split(/[:= ]\s*/).pop()! }));
}
