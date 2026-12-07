package tlspin

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"strings"
	"time"
)

const CertificateType = "managed-self-signed-leaf"

type PublicCertificate struct {
	ID        string `json:"id"`
	Type      string `json:"type"`
	Version   int    `json:"version"`
	Name      string `json:"name"`
	SHA256    string `json:"sha256"`
	NotBefore int64  `json:"notBefore"`
	NotAfter  int64  `json:"notAfter"`
	CertFile  string `json:"certFile"`
	KeyFile   string `json:"keyFile"`
}

func ValidateName(name string) error {
	if name == "" || name != strings.TrimSpace(name) || len(name) > 253 {
		return errors.New("certificate name must be an IP address or DNS name")
	}
	if net.ParseIP(name) != nil {
		return nil
	}
	for _, label := range strings.Split(name, ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return errors.New("invalid certificate DNS name")
		}
		for _, c := range label {
			allowed := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-'
			if !allowed {
				return errors.New("certificate DNS name must use ASCII labels")
			}
		}
	}
	return nil
}

// GenerateLeaf returns a certificate and private key for node-local storage only.
func GenerateLeaf(name string, days int, now time.Time) ([]byte, []byte, error) {
	if err := ValidateName(name); err != nil {
		return nil, nil, err
	}
	if days < 1 || days > 3650 {
		return nil, nil, errors.New("certificate validity must be between 1 and 3650 days")
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, fmt.Errorf("generate private key: %w", err)
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 159))
	if err != nil {
		return nil, nil, fmt.Errorf("generate certificate serial: %w", err)
	}
	serial.Add(serial, big.NewInt(1))
	template := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: name},
		NotBefore: now.Add(-5 * time.Minute), NotAfter: now.Add(time.Duration(days) * 24 * time.Hour),
		BasicConstraintsValid: true, IsCA: false,
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	if ip := net.ParseIP(name); ip != nil {
		template.IPAddresses = []net.IP{ip}
	} else {
		template.DNSNames = []string{name}
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		return nil, nil, fmt.Errorf("create certificate: %w", err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, nil, fmt.Errorf("encode private key: %w", err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
	if _, err := ValidatePair(certPEM, keyPEM, now); err != nil {
		return nil, nil, err
	}
	return certPEM, keyPEM, nil
}

func ValidatePair(certPEM, keyPEM []byte, now time.Time) (*x509.Certificate, error) {
	block, rest := pem.Decode(certPEM)
	if block == nil || block.Type != "CERTIFICATE" || len(strings.TrimSpace(string(rest))) != 0 {
		return nil, errors.New("expected one PEM leaf certificate")
	}
	leaf, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse leaf certificate: %w", err)
	}
	if leaf.IsCA || !leaf.BasicConstraintsValid {
		return nil, errors.New("pinning requires a leaf certificate with CA:FALSE")
	}
	criticalConstraints := false
	for _, extension := range leaf.Extensions {
		if extension.Id.String() == "2.5.29.19" {
			criticalConstraints = extension.Critical
		}
	}
	if !criticalConstraints {
		return nil, errors.New("leaf certificate basic constraints must be critical")
	}
	if now.Before(leaf.NotBefore) || !now.Before(leaf.NotAfter) {
		return nil, errors.New("leaf certificate is outside its validity period")
	}
	if leaf.KeyUsage&x509.KeyUsageDigitalSignature == 0 {
		return nil, errors.New("leaf certificate does not permit digital signatures")
	}
	serverAuth := false
	for _, usage := range leaf.ExtKeyUsage {
		serverAuth = serverAuth || usage == x509.ExtKeyUsageServerAuth
	}
	if !serverAuth {
		return nil, errors.New("leaf certificate must permit TLS server authentication")
	}
	if _, err := tls.X509KeyPair(certPEM, keyPEM); err != nil {
		return nil, errors.New("private key does not match the leaf certificate")
	}
	return leaf, nil
}

func LeafHash(leaf *x509.Certificate) string {
	sum := sha256.Sum256(leaf.Raw)
	return hex.EncodeToString(sum[:])
}
