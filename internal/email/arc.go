package email

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Verifying an ARC chain (RFC 8617). A receiving server that checks ARC records arc=pass
// itself (dmarcVerdict). One that does not, such as Amazon SES, leaves a forwarded message
// with nothing but its DMARC failure, so the chain is verified here.

// arcLookupTimeout bounds one DNS lookup of a sealer's key.
const arcLookupTimeout = 5 * time.Second

// arcKeyBits is the smallest RSA key a signature counts with (RFC 8301).
const arcKeyBits = 1024

// lookupTXT reads a name's TXT records (net.Resolver's; tests use their own).
type lookupTXT func(ctx context.Context, name string) ([]string, error)

// forwardedVerified reports a message that failed DMARC here but passed it before it was
// forwarded, for a receiving server whose results say nothing about ARC or a composite
// verdict: a server that did check is believed as it stands. The chain has to be one
// forwardedPass accepts, so keys are only ever looked up for trusted sealers. A chain
// whose keys cannot be read is not verified.
func (s *service) forwardedVerified(ctx context.Context, raw []byte, trusted []string) bool {
	fields := headerFields(raw)
	v, ok := trustedResults(fields, trusted)
	if !ok {
		return false
	}
	_, clauses := splitAuthResults(v)
	results := readResults(clauses)
	if results["dmarc"].value != "fail" || results["arc"].value != "" || results["compauth"].value != "" {
		return false
	}
	if !forwardedPass(fields, trusted) {
		return false
	}
	if err := verifyARC(ctx, raw, s.lookupTXT); err != nil {
		s.log.Info("arc chain not verified", "err", err)
		return false
	}
	return true
}

// arcSet is one instance of a chain: its three header fields.
type arcSet struct {
	results, signature, seal *rawField
	sigTags, sealTags        map[string]string
}

// verifyARC checks a message's ARC chain as RFC 8617 section 5.2 has a receiver do: the
// sets are complete and in order, the newest ARC-Message-Signature covers the message as
// it arrived, and every ARC-Seal verifies. It returns nil for a valid chain only.
func verifyARC(ctx context.Context, raw []byte, lookup lookupTXT) error {
	fields, body := splitRaw(raw)
	sets, err := arcSets(fields)
	if err != nil {
		return err
	}
	keys := map[string]*rsa.PublicKey{}
	key := func(tags map[string]string) (*rsa.PublicKey, error) {
		name := tagText(tags["s"]) + "._domainkey." + tagText(tags["d"])
		if k := keys[name]; k != nil {
			return k, nil
		}
		k, err := dkimKey(ctx, name, lookup)
		if err == nil {
			keys[name] = k
		}
		return k, err
	}
	newest := sets[len(sets)-1]
	if err := verifyMessageSignature(newest, fields, body, key); err != nil {
		return fmt.Errorf("message signature %d: %w", len(sets), err)
	}
	for n := len(sets); n >= 1; n-- {
		if err := verifySeal(sets[:n], key); err != nil {
			return fmt.Errorf("seal %d: %w", n, err)
		}
	}
	return nil
}

// arcSets collects the ARC sets, first instance first. Each of instances 1 to N has one
// field of each kind, and says the chain before it was valid.
func arcSets(fields []rawField) ([]arcSet, error) {
	byInstance := map[int]*arcSet{}
	for i := range fields {
		f := &fields[i]
		var n int
		var tags map[string]string
		var err error
		switch f.name {
		case "arc-authentication-results":
			inst, _, ok := arcInstance(f.value())
			if !ok {
				return nil, errors.New("results without an instance")
			}
			n = inst
		case "arc-message-signature", "arc-seal":
			if tags, err = tagList(f.value()); err != nil {
				return nil, err
			}
			if n, err = strconv.Atoi(tagText(tags["i"])); err != nil || n < 1 || n > maxARCInstances {
				return nil, errors.New("signature without an instance")
			}
		default:
			continue
		}
		set := byInstance[n]
		if set == nil {
			set = &arcSet{}
			byInstance[n] = set
		}
		slot := &set.results
		switch f.name {
		case "arc-message-signature":
			slot, set.sigTags = &set.signature, tags
		case "arc-seal":
			slot, set.sealTags = &set.seal, tags
		}
		if *slot != nil {
			return nil, fmt.Errorf("instance %d repeats a field", n)
		}
		*slot = f
	}
	if len(byInstance) == 0 {
		return nil, errors.New("no chain")
	}
	sets := make([]arcSet, 0, len(byInstance))
	for n := 1; n <= len(byInstance); n++ {
		set := byInstance[n]
		if set == nil || set.results == nil || set.signature == nil || set.seal == nil {
			return nil, fmt.Errorf("instance %d is incomplete", n)
		}
		want := "pass"
		if n == 1 {
			want = "none"
		}
		if got := strings.ToLower(tagText(set.sealTags["cv"])); got != want {
			return nil, fmt.Errorf("instance %d says cv=%.10s", n, got)
		}
		sets = append(sets, *set)
	}
	return sets, nil
}

type keyFor func(tags map[string]string) (*rsa.PublicKey, error)

// verifyMessageSignature checks an ARC-Message-Signature, which signs the message like a
// DKIM-Signature (RFC 6376 section 3.7). It has to cover From and the whole body.
func verifyMessageSignature(set arcSet, fields []rawField, body []byte, key keyFor) error {
	tags := set.sigTags
	if err := signatureTags(tags, "bh", "h"); err != nil {
		return err
	}
	if _, partial := tags["l"]; partial {
		return errors.New("covers part of the body only")
	}
	headerCanon, bodyCanon, _ := strings.Cut(strings.ToLower(tagText(tags["c"])), "/")
	header, ok := headerCanons[headerCanon]
	if !ok {
		return errors.New("unknown header canonicalization")
	}
	bodyHash := sha256.New()
	switch bodyCanon {
	case "", "simple":
		simpleBody(bodyHash, body)
	case "relaxed":
		relaxedBody(bodyHash, body)
	default:
		return errors.New("unknown body canonicalization")
	}
	if want, err := base64.StdEncoding.DecodeString(tagText(tags["bh"])); err != nil || !bytes.Equal(want, bodyHash.Sum(nil)) {
		return errors.New("the body changed")
	}

	// Each name takes the lowest field of that name not taken yet; one that is not there
	// signs its absence.
	byName := map[string][]*rawField{}
	for i := range fields {
		byName[fields[i].name] = append(byName[fields[i].name], &fields[i])
	}
	signed := sha256.New()
	from := false
	for _, name := range strings.Split(strings.ToLower(tagText(tags["h"])), ":") {
		switch name {
		case "arc-seal":
			return errors.New("signs a seal")
		case "from":
			from = true
		}
		left := byName[name]
		if len(left) == 0 {
			continue
		}
		byName[name] = left[:len(left)-1]
		_, _ = io.WriteString(signed, header(left[len(left)-1].raw))
	}
	if !from {
		return errors.New("does not cover From")
	}
	_, _ = io.WriteString(signed, strings.TrimSuffix(header(set.signature.unsigned()), "\r\n"))
	return checkSignature(tags, signed.Sum(nil), key)
}

// verifySeal checks the seal of the last of sets, which signs every ARC field up to and
// including itself, always relaxed (RFC 8617 section 5.1.1).
func verifySeal(sets []arcSet, key keyFor) error {
	last := sets[len(sets)-1]
	if err := signatureTags(last.sealTags, "cv"); err != nil {
		return err
	}
	if _, has := last.sealTags["h"]; has {
		return errors.New("names signed fields")
	}
	signed := sha256.New()
	for i, set := range sets {
		_, _ = io.WriteString(signed, relaxedHeader(set.results.raw))
		_, _ = io.WriteString(signed, relaxedHeader(set.signature.raw))
		if i < len(sets)-1 {
			_, _ = io.WriteString(signed, relaxedHeader(set.seal.raw))
		}
	}
	_, _ = io.WriteString(signed, strings.TrimSuffix(relaxedHeader(last.seal.unsigned()), "\r\n"))
	return checkSignature(last.sealTags, signed.Sum(nil), key)
}

// signatureTags checks the tags every ARC signature has, and more.
func signatureTags(tags map[string]string, more ...string) error {
	for _, t := range append([]string{"a", "b", "d", "s"}, more...) {
		if tagText(tags[t]) == "" {
			return fmt.Errorf("no %s tag", t)
		}
	}
	if !strings.EqualFold(tagText(tags["a"]), "rsa-sha256") {
		return errors.New("unknown algorithm")
	}
	return nil
}

func checkSignature(tags map[string]string, digest []byte, key keyFor) error {
	sig, err := base64.StdEncoding.DecodeString(tagText(tags["b"]))
	if err != nil {
		return errors.New("malformed signature")
	}
	k, err := key(tags)
	if err != nil {
		return err
	}
	return rsa.VerifyPKCS1v15(k, crypto.SHA256, digest, sig)
}

// dkimKey reads a signing key from DNS (RFC 6376 section 3.6). A lookup that fails for
// any reason but a missing name is tried again.
func dkimKey(ctx context.Context, name string, lookup lookupTXT) (*rsa.PublicKey, error) {
	var records []string
	var err error
	for range 3 {
		lctx, cancel := context.WithTimeout(ctx, arcLookupTimeout)
		records, err = lookup(lctx, name)
		cancel()
		var dns *net.DNSError
		if err == nil || ctx.Err() != nil || errors.As(err, &dns) && dns.IsNotFound {
			break
		}
	}
	if err != nil {
		return nil, fmt.Errorf("key lookup: %w", err)
	}
	for _, r := range records {
		if k, err := parseDKIMKey(r); err == nil {
			return k, nil
		}
	}
	return nil, errors.New("no usable key")
}

func parseDKIMKey(record string) (*rsa.PublicKey, error) {
	tags, err := tagList(record)
	if err != nil {
		return nil, err
	}
	// allows reports a colon-separated tag that is absent or lists one of want.
	allows := func(tag string, want ...string) bool {
		list, ok := tags[tag]
		if !ok {
			return true
		}
		for _, v := range strings.Split(strings.ToLower(tagText(list)), ":") {
			if slicesContainsExact(want, v) {
				return true
			}
		}
		return false
	}
	if v, ok := tags["v"]; ok && v != "DKIM1" || !allows("k", "rsa") || !allows("h", "sha256") || !allows("s", "*", "email") {
		return nil, errors.New("not a key for this")
	}
	der, err := base64.StdEncoding.DecodeString(tagText(tags["p"]))
	if err != nil || len(der) == 0 {
		return nil, errors.New("no key")
	}
	k, err := x509.ParsePKCS1PublicKey(der)
	if err != nil {
		pub, err := x509.ParsePKIXPublicKey(der)
		if err != nil {
			return nil, err
		}
		var ok bool
		if k, ok = pub.(*rsa.PublicKey); !ok {
			return nil, errors.New("not an RSA key")
		}
	}
	if k.N.BitLen() < arcKeyBits {
		return nil, errors.New("key too short")
	}
	return k, nil
}

// tagNameRe is a tag's name (RFC 6376 section 3.2).
var tagNameRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*$`)

// tagList parses a DKIM tag list ("a=rsa-sha256; d=google.com"). A repeated or malformed
// tag spoils the list.
func tagList(v string) (map[string]string, error) {
	tags := map[string]string{}
	parts := strings.Split(v, ";")
	for i, part := range parts {
		if strings.TrimSpace(part) == "" && i == len(parts)-1 {
			break
		}
		name, value, ok := strings.Cut(part, "=")
		name = strings.TrimSpace(name)
		if _, seen := tags[name]; !ok || !tagNameRe.MatchString(name) || seen {
			return nil, errors.New("malformed tag list")
		}
		tags[name] = strings.TrimSpace(value)
	}
	return tags, nil
}

// tagText is a tag's value without the whitespace folding puts in it.
func tagText(v string) string { return strings.Join(strings.Fields(v), "") }

// rawField is a header field as it was sent, folding and line ending included, with its
// name in lower case.
type rawField struct{ name, raw string }

func (f *rawField) value() string {
	_, v, _ := strings.Cut(f.raw, ":")
	return v
}

// unsigned is the field with its b= tag empty, as its own signature covers it.
func (f *rawField) unsigned() string {
	name, v, _ := strings.Cut(strings.TrimSuffix(f.raw, "\r\n"), ":")
	parts := strings.Split(v, ";")
	for i, part := range parts {
		if tag, _, ok := strings.Cut(part, "="); ok && strings.TrimSpace(tag) == "b" {
			parts[i] = tag + "="
		}
	}
	return name + ":" + strings.Join(parts, ";") + "\r\n"
}

// splitRaw splits a message into its header fields and its body, every line ending in
// CRLF as it is on the wire.
func splitRaw(raw []byte) ([]rawField, []byte) {
	raw = bytes.ReplaceAll(bytes.ReplaceAll(raw, []byte("\r\n"), []byte("\n")), []byte("\n"), []byte("\r\n"))
	header, body, found := bytes.Cut(raw, []byte("\r\n\r\n"))
	if found {
		header = raw[:len(header)+2]
	}
	var fields []rawField
	for _, line := range strings.SplitAfter(string(header), "\r\n") {
		if line == "" {
			continue
		}
		if (line[0] == ' ' || line[0] == '\t') && len(fields) > 0 {
			fields[len(fields)-1].raw += line
			continue
		}
		name, _, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		fields = append(fields, rawField{name: strings.ToLower(strings.TrimSpace(name)), raw: line})
	}
	return fields, body
}

// Canonicalization (RFC 6376 section 3.4).

var headerCanons = map[string]func(string) string{
	"":        simpleHeader,
	"simple":  simpleHeader,
	"relaxed": relaxedHeader,
}

func simpleHeader(raw string) string { return raw }

func relaxedHeader(raw string) string {
	name, v, _ := strings.Cut(raw, ":")
	return strings.ToLower(strings.TrimSpace(name)) + ":" + strings.Join(strings.FieldsFunc(v, func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\r' || r == '\n'
	}), " ") + "\r\n"
}

func simpleBody(w io.Writer, body []byte) {
	for bytes.HasSuffix(body, []byte("\r\n")) {
		body = body[:len(body)-2]
	}
	_, _ = w.Write(body)
	_, _ = io.WriteString(w, "\r\n")
}

func relaxedBody(w io.Writer, body []byte) {
	blank := 0
	for len(body) > 0 {
		line, rest, _ := bytes.Cut(body, []byte("\r\n"))
		body = rest
		line = relaxedLine(line)
		if len(line) == 0 {
			blank++
			continue
		}
		for ; blank > 0; blank-- {
			_, _ = io.WriteString(w, "\r\n")
		}
		_, _ = w.Write(line)
		_, _ = io.WriteString(w, "\r\n")
	}
}

// relaxedLine drops a line's trailing whitespace and makes every other run of it one space.
func relaxedLine(line []byte) []byte {
	out := make([]byte, 0, len(line))
	space := false
	for _, c := range line {
		if c == ' ' || c == '\t' {
			space = true
			continue
		}
		if space {
			out = append(out, ' ')
			space = false
		}
		out = append(out, c)
	}
	return out
}
