// opendesk inbound email relay for Amazon SES.
//
// SES receives every message for in.opendesk.sh, whatever its SPF, DKIM and DMARC
// results: forwarded mail fails those by design, and the API is what decides about it.
// SES stores the message in S3 and announces it on SNS; the queue behind that topic
// invokes this function (deploy/terraform/modules/ses-inbound), which POSTs the raw
// message to the API like the Cloudflare Email Worker does:
//
//   POST {INBOUND_URL}?to=<rcpt>
//   OD-Inbound-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>
//   OD-Envelope-From: <envelope sender>
//   Content-Type: message/rfc822
//
// Sender checks: SES's verdicts go on top of the message as one Authentication-Results
// header under the inbound domain's own name, which the API trusts (INBOUND_AUTHSERV_ID)
// and reads before anything the sender wrote. They come from the notification, which only
// SES writes. SES does not check ARC; the API verifies the chain itself (internal/email/arc.go).
//
// Outcomes:
//   - accepted by the API, or no mailbox has the address: the stored message is deleted.
//   - 400 or 413, which no retry changes: logged, and the stored message stays until the
//     bucket expires it.
//   - anything else throws: the queue delivers the message again, and after its last try
//     moves it to the dead-letter queue.
//
// No dependencies: the AWS SDK is part of the Lambda Node.js runtime.
import { createHmac } from "node:crypto";

export const ATTEMPT_TIMEOUT_MS = 30_000;
/** Waits before attempts 2 and 3; longer outages are the queue's to retry. */
export const BACKOFF_MS = [500, 2_000];

/** The OD-Inbound-Signature value for a message at unix time t. */
export function signInbound(secret, t, to, from, body) {
  const mac = createHmac("sha256", secret).update(`${t}.${to}.${from}.`).update(body).digest("hex");
  return `t=${t},v1=${mac}`;
}

const RESULTS = { PASS: "pass", FAIL: "fail", GRAY: "none", PROCESSING_FAILED: "temperror" };
const POLICIES = new Set(["none", "quarantine", "reject"]);

/** SES's verdicts as an Authentication-Results header (RFC 8601) by authservId. */
export function authResults(authservId, receipt) {
  const result = (verdict) => RESULTS[verdict?.status] ?? "temperror";
  let dmarc = `dmarc=${result(receipt.dmarcVerdict)}`;
  // What the sender's domain asks for a failure, in the form Gmail writes it: with
  // dis=NONE the API opens a normal ticket, still marked unverified.
  const policy = String(receipt.dmarcPolicy ?? "").toLowerCase();
  if (receipt.dmarcVerdict?.status === "FAIL" && POLICIES.has(policy)) {
    dmarc += ` (p=${policy.toUpperCase()} dis=${policy.toUpperCase()})`;
  }
  return `Authentication-Results: ${authservId};\r\n\tspf=${result(receipt.spfVerdict)}; dkim=${result(receipt.dkimVerdict)}; ${dmarc}\r\n`;
}

/** The envelope sender; empty for the null sender of a delivery report. */
export function envelopeFrom(source) {
  const v = String(source ?? "").trim().replace(/^<|>$/g, "");
  return v.includes("@") ? v : "";
}

const domainOf = (addr) => addr.slice(addr.lastIndexOf("@") + 1).toLowerCase();

async function post(deps, to, from, body) {
  let last = "";
  for (let attempt = 1; attempt <= BACKOFF_MS.length + 1; attempt++) {
    if (attempt > 1) await deps.sleep(BACKOFF_MS[attempt - 2]);
    let res;
    try {
      res = await deps.fetch(`${deps.url}?to=${encodeURIComponent(to)}`, {
        method: "POST",
        headers: {
          "Content-Type": "message/rfc822",
          "OD-Inbound-Signature": signInbound(await deps.secret(), Math.floor(deps.now() / 1000), to, from, body),
          "OD-Envelope-From": from,
          "User-Agent": "opendesk-inbound-email",
        },
        body,
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      });
    } catch (err) {
      last = err instanceof Error ? err.name : "network error";
      continue;
    }
    await res.body?.cancel().catch(() => {});
    if (res.ok || res.status === 400 || res.status === 404 || res.status === 413) return res.status;
    last = `status ${res.status}`;
    // The secret may have been replaced since it was read.
    if (res.status === 401) deps.forgetSecret();
  }
  throw new Error(`inbound API: ${last}`);
}

/** Delivers the message of one SES notification to the API. */
export async function deliver(notification, deps) {
  const { receipt, mail } = notification;
  if (notification.notificationType !== "Received" || receipt?.action?.type !== "S3") {
    deps.log({ msg: "not an inbound message" });
    return;
  }
  const key = receipt.action.objectKey;
  const raw = await deps.read(key);
  if (!raw) {
    // A queue can deliver twice; the first time deleted the message.
    deps.log({ msg: "message already handled", key });
    return;
  }
  const body = Buffer.concat([Buffer.from(authResults(deps.domain, receipt)), raw]);
  const from = envelopeFrom(mail.source);
  const meta = { key, size: raw.length, dmarc: receipt.dmarcVerdict?.status };
  const rcpts = [...new Set(receipt.recipients)].filter((r) => domainOf(r) === deps.domain);

  let keep = false;
  let failure;
  for (const to of rcpts) {
    try {
      const status = await post(deps, to, from, body);
      const accepted = status < 400;
      deps.log({ msg: accepted ? "inbound delivered" : "inbound rejected", status, ...meta });
      if (!accepted && status !== 404) keep = true;
    } catch (err) {
      // The other recipients still get theirs; the API drops what it already has on a retry.
      failure = err;
      deps.log({ msg: "inbound post failed", error: err.message, ...meta });
    }
  }
  if (failure) throw failure;
  if (!keep) await deps.remove(key);
}

let runtime;

/** The real dependencies, made once per function instance. */
async function awsDeps(env) {
  const { S3Client, GetObjectCommand, DeleteObjectCommand } = await import("@aws-sdk/client-s3");
  const { SecretsManagerClient, GetSecretValueCommand } = await import("@aws-sdk/client-secrets-manager");
  const s3 = new S3Client({});
  const secrets = new SecretsManagerClient({});
  let secret;
  return {
    url: env.INBOUND_URL,
    domain: env.INBOUND_DOMAIN.toLowerCase(),
    fetch,
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (line) => console.log(JSON.stringify(line)),
    secret: async () => (secret ??= (await secrets.send(new GetSecretValueCommand({ SecretId: env.INBOUND_SECRET_ARN }))).SecretString),
    forgetSecret: () => { secret = undefined; },
    read: async (Key) => {
      try {
        const res = await s3.send(new GetObjectCommand({ Bucket: env.BUCKET, Key }));
        return Buffer.from(await res.Body.transformToByteArray());
      } catch (err) {
        if (err.name === "NoSuchKey") return null;
        throw err;
      }
    },
    remove: (Key) => s3.send(new DeleteObjectCommand({ Bucket: env.BUCKET, Key })),
  };
}

/** SQS event source, one message at a time. */
export async function handler(event) {
  runtime ??= await awsDeps(process.env);
  for (const record of event.Records) await deliver(JSON.parse(record.body), runtime);
}
