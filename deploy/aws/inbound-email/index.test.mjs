import assert from "node:assert/strict";
import { test } from "node:test";

import { authResults, deliver, envelopeFrom, signInbound } from "./index.mjs";

const RAW = Buffer.from("From: jane@example.com\r\nSubject: hi\r\n\r\nHello\r\n");

function notification(over = {}, mail = {}) {
  return {
    notificationType: "Received",
    receipt: {
      recipients: ["t0k3n@in.opendesk.sh"],
      spfVerdict: { status: "PASS" },
      dkimVerdict: { status: "GRAY" },
      dmarcVerdict: { status: "FAIL" },
      dmarcPolicy: "reject",
      action: { type: "S3", bucketName: "b", objectKey: "msg1" },
      ...over,
    },
    mail: { source: "support+caf_=t0k3n=in.opendesk.sh@acme.example", ...mail },
  };
}

/** Dependencies over an in-memory bucket; statuses are the API's answers in order. */
function world(statuses, { stored = { msg1: RAW } } = {}) {
  const w = { posts: [], logs: [], slept: [], stored: { ...stored }, secrets: ["old", "new"], secretReads: 0 };
  let secret;
  w.deps = {
    url: "https://api.test/v1/inbound/email",
    domain: "in.opendesk.sh",
    now: () => 1_764_000_000_000,
    sleep: async (ms) => void w.slept.push(ms),
    log: (l) => w.logs.push(l),
    secret: async () => (secret ??= w.secrets[w.secretReads++]),
    forgetSecret: () => { secret = undefined; },
    read: async (k) => w.stored[k] ?? null,
    remove: async (k) => void delete w.stored[k],
    fetch: async (url, init) => {
      w.posts.push({ url, ...init });
      const s = statuses[Math.min(w.posts.length, statuses.length) - 1];
      if (s === "down") throw new TypeError("fetch failed");
      return new Response("{}", { status: s });
    },
  };
  return w;
}

test("the signature is the one the API checks", () => {
  // printf '1764000000.a@in.test.b@x.test.raw' | openssl dgst -sha256 -hmac secret
  assert.equal(
    signInbound("secret", 1764000000, "a@in.test", "b@x.test", Buffer.from("raw")),
    "t=1764000000,v1=32e4ca36309c139223eb87604e2a63ed5c4ce4c72a271ffe01cfef708df94742",
  );
});

test("a message that fails DMARC is delivered with SES's verdicts on top", async () => {
  const w = world([202]);
  await deliver(notification(), w.deps);
  assert.equal(w.posts.length, 1);
  const [p] = w.posts;
  assert.equal(p.url, "https://api.test/v1/inbound/email?to=t0k3n%40in.opendesk.sh");
  assert.equal(p.headers["OD-Envelope-From"], "support+caf_=t0k3n=in.opendesk.sh@acme.example");
  assert.equal(
    p.body.toString(),
    "Authentication-Results: in.opendesk.sh;\r\n\tspf=pass; dkim=none; dmarc=fail (p=REJECT dis=REJECT)\r\n" + RAW,
  );
  assert.equal(
    p.headers["OD-Inbound-Signature"],
    signInbound("old", 1764000000, "t0k3n@in.opendesk.sh", p.headers["OD-Envelope-From"], p.body),
  );
  assert.deepEqual(w.stored, {}, "delivered mail is not kept");
});

test("results name a disposition only for a failure", () => {
  const of = (status, dmarcPolicy) => authResults("in.test", { dmarcVerdict: { status }, dmarcPolicy }).split("; ").at(-1).trim();
  assert.equal(of("FAIL", "none"), "dmarc=fail (p=NONE dis=NONE)");
  assert.equal(of("FAIL", undefined), "dmarc=fail");
  assert.equal(of("FAIL", "none) x=("), "dmarc=fail");
  assert.equal(of("PASS", undefined), "dmarc=pass");
  assert.equal(of("GRAY", undefined), "dmarc=none");
  assert.equal(of("PROCESSING_FAILED", undefined), "dmarc=temperror");
  assert.equal(of(undefined, undefined), "dmarc=temperror");
});

test("a delivery report has the null sender", () => {
  for (const s of ["", "<>", "MAILER-DAEMON", undefined, null]) assert.equal(envelopeFrom(s), "");
  assert.equal(envelopeFrom("<a@x.test>"), "a@x.test");
});

test("the API being down leaves the message for the queue to retry", async () => {
  const w = world(["down", 503, 502]);
  await assert.rejects(deliver(notification(), w.deps), /status 502/);
  assert.equal(w.posts.length, 3);
  assert.deepEqual(w.slept, [500, 2000]);
  assert.ok(w.stored.msg1);
});

test("a replaced secret is read again", async () => {
  const w = world([401, 202]);
  await deliver(notification(), w.deps);
  assert.equal(w.secretReads, 2);
  assert.deepEqual(w.stored, {});
});

test("an unknown address is dropped; a message the API cannot take is kept", async () => {
  const unknown = world([404]);
  await deliver(notification(), unknown.deps);
  assert.equal(unknown.posts.length, 1);
  assert.deepEqual(unknown.stored, {});

  const big = world([413]);
  await deliver(notification(), big.deps);
  assert.equal(big.posts.length, 1);
  assert.ok(big.stored.msg1);
});

test("each forwarding address gets the message, whatever happens to another", async () => {
  const recipients = ["one@in.opendesk.sh", "two@IN.opendesk.sh", "one@in.opendesk.sh", "x@elsewhere.test"];
  const w = world([503, 503, 503, 202]);
  await assert.rejects(deliver(notification({ recipients }), w.deps));
  assert.deepEqual([...new Set(w.posts.map((p) => new URL(p.url).searchParams.get("to")))], ["one@in.opendesk.sh", "two@IN.opendesk.sh"]);
  assert.ok(w.stored.msg1, "kept until every address has it");
});

test("a second delivery of the same notification does nothing", async () => {
  const w = world([202], { stored: {} });
  await deliver(notification(), w.deps);
  assert.equal(w.posts.length, 0);
});

test("anything but a stored message is ignored", async () => {
  const w = world([202]);
  await deliver({ notificationType: "AmazonSnsSubscriptionSucceeded" }, w.deps);
  assert.equal(w.posts.length, 0);
});

test("logs carry no address and no secret", async () => {
  const w = world([202]);
  await deliver(notification(), w.deps);
  assert.doesNotMatch(JSON.stringify(w.logs), /@|old|t0k3n/);
});
