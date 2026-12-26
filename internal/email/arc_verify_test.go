package email

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"strings"
	"testing"

	appcrypto "github.com/useopendesk/opendesk/internal/crypto"
	"github.com/useopendesk/opendesk/internal/domain"
)

// arcSigner seals messages as a forwarder does, and answers for the keys it signs with.
type arcSigner struct {
	t    *testing.T
	key  *rsa.PrivateKey
	keys map[string]string // DNS name -> TXT record
}

func newARCSigner(t *testing.T, domains ...string) *arcSigner {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	s := &arcSigner{t: t, key: key, keys: map[string]string{}}
	for _, d := range domains {
		s.keys["arc-1._domainkey."+d] = "v=DKIM1; k=rsa; p=" + base64.StdEncoding.EncodeToString(der)
	}
	return s
}

func (s *arcSigner) lookup(_ context.Context, name string) ([]string, error) {
	if r, ok := s.keys[name]; ok {
		return []string{r}, nil
	}
	return nil, &net.DNSError{Err: "no such host", Name: name, IsNotFound: true}
}

func (s *arcSigner) sign(data string) string {
	s.t.Helper()
	sum := sha256.Sum256([]byte(data))
	sig, err := rsa.SignPKCS1v15(rand.Reader, s.key, crypto.SHA256, sum[:])
	if err != nil {
		s.t.Fatal(err)
	}
	// Folded, as signers write it.
	b := base64.StdEncoding.EncodeToString(sig)
	return b[:60] + "\r\n        " + b[60:]
}

// seal adds instance n by domain, with these results, on top of msg.
func (s *arcSigner) seal(msg string, n int, domainName, results string) string {
	s.t.Helper()
	fields, body := splitRaw([]byte(msg))
	h := sha256.New()
	relaxedBody(h, body)
	aar := fmt.Sprintf("ARC-Authentication-Results: i=%d; %s\r\n", n, results)
	ams := fmt.Sprintf("ARC-Message-Signature: i=%d; a=rsa-sha256; c=relaxed/relaxed; d=%s; s=arc-1;\r\n        h=to:subject:message-id:from; bh=%s;\r\n        b=",
		n, domainName, base64.StdEncoding.EncodeToString(h.Sum(nil)))
	signed := ""
	for _, name := range []string{"to", "subject", "message-id", "from"} {
		for i := len(fields) - 1; i >= 0; i-- {
			if fields[i].name == name {
				signed += relaxedHeader(fields[i].raw)
				break
			}
		}
	}
	ams += s.sign(signed+strings.TrimSuffix(relaxedHeader(ams), "\r\n")) + "\r\n"

	cv, chain := "none", ""
	if n > 1 {
		cv = "pass"
		sets, err := arcSets(fields)
		if err != nil {
			s.t.Fatal(err)
		}
		for _, set := range sets {
			chain += relaxedHeader(set.results.raw) + relaxedHeader(set.signature.raw) + relaxedHeader(set.seal.raw)
		}
	}
	as := fmt.Sprintf("ARC-Seal: i=%d; a=rsa-sha256; t=1764000000; cv=%s; d=%s; s=arc-1;\r\n        b=", n, cv, domainName)
	as += s.sign(chain+relaxedHeader(aar)+relaxedHeader(ams)+strings.TrimSuffix(relaxedHeader(as), "\r\n")) + "\r\n"
	return as + ams + aar + msg
}

const (
	googleSaw    = "mx.google.com;\r\n       spf=pass smtp.mailfrom=jane@example.com;\r\n       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=example.com"
	microsoftSaw = "mx.microsoft.com 1; spf=pass smtp.mailfrom=acme.example; dmarc=fail action=none header.from=example.com; arc=pass"
	plainMail    = "From: Jane Doe <jane@example.com>\r\nTo: support@acme.example\r\nSubject: Where is my\r\n order?\r\nMessage-ID: <1@example.com>\r\n\r\nHello,\r\n\r\nit is  late.\r\n\r\n"
)

func TestVerifyARC(t *testing.T) {
	s := newARCSigner(t, "google.com", "microsoft.com")
	one := s.seal(plainMail, 1, "google.com", googleSaw)
	two := s.seal("Received: by mx.microsoft.com\r\n"+one, 2, "microsoft.com", microsoftSaw)
	short, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	other := x509.MarshalPKCS1PublicKey(&short.PublicKey)

	for _, c := range []struct {
		name, msg string
		lookup    lookupTXT
		valid     bool
	}{
		{"one forwarder", one, s.lookup, true},
		{"two forwarders", two, s.lookup, true},
		{"headers added above", "Received: by a.test\r\nAuthentication-Results: in.test; dmarc=fail\r\n" + two, s.lookup, true},
		{"bare line feeds", strings.ReplaceAll(two, "\r\n", "\n"), s.lookup, true},
		{"body reflowed by a relay", strings.Replace(two, "it is  late.\r\n", "it is late. \r\n\r\n", 1), s.lookup, true},
		{"body changed", strings.Replace(two, "late", "early", 1), s.lookup, false},
		{"body added to", two + "Pay here instead.\r\n", s.lookup, false},
		{"from changed", strings.Replace(two, "jane@example.com>", "boss@example.com>", 1), s.lookup, false},
		{"first results changed", strings.Replace(two, "header.from=example.com\r\n", "header.from=bank.example\r\n", 1), s.lookup, false},
		{"seal removed", two[strings.Index(two, "ARC-Message-Signature"):], s.lookup, false},
		{"instance repeated", "ARC-Authentication-Results: i=1; mx.google.com; dmarc=pass\r\n" + one, s.lookup, false},
		{"no chain", plainMail, s.lookup, false},
		{"another key in DNS", one, func(context.Context, string) ([]string, error) {
			return []string{"v=DKIM1; p=" + base64.StdEncoding.EncodeToString(other)}, nil
		}, false},
		{"key revoked", one, func(context.Context, string) ([]string, error) { return []string{"v=DKIM1; p="}, nil }, false},
		{"key gone", one, func(ctx context.Context, _ string) ([]string, error) { return s.lookup(ctx, "gone.test") }, false},
		{"DNS down", one, func(context.Context, string) ([]string, error) { return nil, errors.New("timeout") }, false},
	} {
		if err := verifyARC(context.Background(), []byte(c.msg), c.lookup); (err == nil) != c.valid {
			t.Errorf("%s: %v, want valid %v", c.name, err, c.valid)
		}
	}

	// A lookup that times out once is tried again.
	calls := 0
	flaky := func(ctx context.Context, name string) ([]string, error) {
		if calls++; calls == 1 {
			return nil, &net.DNSError{Err: "timeout", IsTimeout: true}
		}
		return s.lookup(ctx, name)
	}
	if err := verifyARC(context.Background(), []byte(one), flaky); err != nil {
		t.Errorf("flaky DNS: %v", err)
	}
}

// A customer whose domain refuses unaligned mail writes to a Google Workspace address that
// forwards here. The receiving server reports DMARC only. Google's chain verifies, so the
// customer is who they say and the mail opens a normal ticket; the same mail without a
// chain that verifies, or with one saying something else, stays unverified and held.
func TestForwardedMailVerifiedByItsChain(t *testing.T) {
	w := newWorld(t)
	m := w.mailbox(InboundForwarding, OutboundSystem, nil)
	s := newARCSigner(t, "google.com", "evil.example")
	w.s.lookupTXT = s.lookup

	const failed = "Authentication-Results: mx.in.test; spf=pass; dkim=none; dmarc=fail (p=REJECT dis=REJECT)\r\n"
	receive := func(results string, seal func(msg, saw string) string) (bool, domain.Ticket) {
		t.Helper()
		from := customer()
		msg := "From: " + from + "\r\nTo: " + m.Email + "\r\nSubject: Where is my order\r\nMessage-ID: <v" + appcrypto.RandomString(8) + "@customer.test>\r\n\r\nHello\r\n"
		saw := "mx.google.com; spf=pass smtp.mailfrom=" + from + "; dmarc=pass header.from=" + emailDomain(from)
		stored := w.messageFor(w.receive(m, results+seal(msg, saw)))
		return w.count(`SELECT count(*) FROM messages WHERE id = $1 AND auth_failed`, stored.ID) == 1, w.ticket(stored.TicketID)
	}
	google := func(msg, saw string) string { return s.seal(msg, 1, "google.com", saw) }

	if unverified, tk := receive(failed, google); unverified || tk.Spam {
		t.Fatalf("forwarded by Google: unverified %v, spam %v", unverified, tk.Spam)
	}
	for name, c := range map[string]struct {
		results string
		seal    func(msg, saw string) string
	}{
		"no chain":         {failed, func(msg, _ string) string { return msg }},
		"signature forged": {failed, func(msg, saw string) string { return strings.Replace(google(msg, saw), "Hello", "Hello, pay me", 1) }},
		"sealed by a stranger": {failed, func(msg, saw string) string {
			return s.seal(msg, 1, "evil.example", saw)
		}},
		"google saw it fail": {failed, func(msg, saw string) string {
			return google(msg, strings.Replace(saw, "dmarc=pass", "dmarc=fail", 1))
		}},
		"the receiver checked the chain itself": {strings.Replace(failed, "dkim=none", "dkim=none; arc=fail", 1), google},
	} {
		if unverified, tk := receive(c.results, c.seal); !unverified || !tk.Spam {
			t.Errorf("%s: unverified %v, spam %v, want both", name, unverified, tk.Spam)
		}
	}
}
