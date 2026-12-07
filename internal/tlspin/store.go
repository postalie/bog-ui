package tlspin

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/google/uuid"
)

type StoredCertificate struct {
	PublicCertificate
	InboundID int `json:"inboundId"`
}

// Stage creates an immutable version; the inbound references it only after successful apply.
func Stage(root string, inboundID, version int, name string, days int) (StoredCertificate, error) {
	if inboundID <= 0 || version <= 0 {
		return StoredCertificate{}, errors.New("invalid certificate owner or version")
	}
	return stage(root, inboundID, version, name, days)
}

func StageDraft(root, name string, days int) (StoredCertificate, error) {
	return stage(root, 0, 1, name, days)
}

func stage(root string, inboundID, version int, name string, days int) (StoredCertificate, error) {
	certPEM, keyPEM, err := GenerateLeaf(name, days, time.Now())
	if err != nil {
		return StoredCertificate{}, err
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return StoredCertificate{}, fmt.Errorf("create certificate store: %w", err)
	}
	if info, err := os.Lstat(root); err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return StoredCertificate{}, errors.New("certificate store must be a physical directory")
	}
	if err := os.Chmod(root, 0o700); err != nil {
		return StoredCertificate{}, fmt.Errorf("protect certificate store: %w", err)
	}
	id := uuid.NewString()
	directory := filepath.Join(root, id)
	if err := os.Mkdir(directory, 0o700); err != nil {
		return StoredCertificate{}, fmt.Errorf("create certificate version: %w", err)
	}
	complete := false
	defer func() {
		if !complete {
			_ = os.Remove(filepath.Join(directory, "certificate.pem"))
			_ = os.Remove(filepath.Join(directory, "private-key.pem"))
			_ = os.Remove(filepath.Join(directory, "metadata.json"))
			_ = os.Remove(directory)
		}
	}()
	leaf, err := ValidatePair(certPEM, keyPEM, time.Now())
	if err != nil {
		return StoredCertificate{}, err
	}
	result := StoredCertificate{PublicCertificate: PublicCertificate{
		ID: id, Type: CertificateType, Version: version, Name: name, SHA256: LeafHash(leaf),
		NotBefore: leaf.NotBefore.UnixMilli(), NotAfter: leaf.NotAfter.UnixMilli(),
		CertFile: filepath.Join(directory, "certificate.pem"), KeyFile: filepath.Join(directory, "private-key.pem"),
	}, InboundID: inboundID}
	meta, err := json.Marshal(result)
	if err != nil {
		return StoredCertificate{}, err
	}
	for _, entry := range []struct {
		path string
		data []byte
	}{{result.CertFile, certPEM}, {result.KeyFile, keyPEM}, {filepath.Join(directory, "metadata.json"), meta}} {
		file, err := os.OpenFile(entry.path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			return StoredCertificate{}, fmt.Errorf("create managed certificate file: %w", err)
		}
		_, writeErr := file.Write(entry.data)
		syncErr := file.Sync()
		closeErr := file.Close()
		if err := errors.Join(writeErr, syncErr, closeErr); err != nil {
			return StoredCertificate{}, fmt.Errorf("persist managed certificate file: %w", err)
		}
	}
	complete = true
	return result, nil
}

// Read verifies an existing pair without repairing or regenerating it.
func Read(root, id string, inboundID int) (StoredCertificate, error) {
	if inboundID <= 0 {
		return StoredCertificate{}, errors.New("certificate has no bound inbound")
	}
	return readVersion(root, id, inboundID, false)
}

func ReadForRenewal(root, id string, inboundID int) (StoredCertificate, error) {
	if inboundID <= 0 {
		return StoredCertificate{}, errors.New("certificate has no bound inbound")
	}
	return readVersion(root, id, inboundID, true)
}

func readVersion(root, id string, inboundID int, historical bool) (StoredCertificate, error) {
	parsed, err := uuid.Parse(id)
	if err != nil || parsed.String() != id || inboundID < 0 {
		return StoredCertificate{}, errors.New("invalid certificate reference")
	}
	directory := filepath.Join(root, id)
	if info, err := os.Lstat(directory); err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return StoredCertificate{}, errors.New("managed certificate version is missing")
	}
	read := func(name string) ([]byte, error) {
		path := filepath.Join(directory, name)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 64*1024 {
			return nil, errors.New("invalid managed certificate file")
		}
		return os.ReadFile(path)
	}
	meta, err := read("metadata.json")
	if err != nil {
		return StoredCertificate{}, err
	}
	var result StoredCertificate
	if err := json.Unmarshal(meta, &result); err != nil {
		return StoredCertificate{}, errors.New("invalid managed certificate metadata")
	}
	if result.ID != id || result.InboundID != inboundID || result.Type != CertificateType || result.Version <= 0 ||
		result.CertFile != filepath.Join(directory, "certificate.pem") || result.KeyFile != filepath.Join(directory, "private-key.pem") {
		return StoredCertificate{}, errors.New("managed certificate ownership does not match")
	}
	certPEM, err := read("certificate.pem")
	if err != nil {
		return StoredCertificate{}, err
	}
	keyPEM, err := read("private-key.pem")
	if err != nil {
		return StoredCertificate{}, err
	}
	validationTime := time.Now()
	if historical {
		validationTime = time.UnixMilli(result.NotBefore).Add(time.Second)
	}
	leaf, err := ValidatePair(certPEM, keyPEM, validationTime)
	if err != nil {
		return StoredCertificate{}, err
	}
	if result.SHA256 != LeafHash(leaf) || result.NotBefore != leaf.NotBefore.UnixMilli() || result.NotAfter != leaf.NotAfter.UnixMilli() {
		return StoredCertificate{}, errors.New("managed certificate metadata does not match its leaf")
	}
	return result, nil
}

func BindDraft(root, id string, inboundID int) (StoredCertificate, error) {
	if inboundID <= 0 {
		return StoredCertificate{}, errors.New("invalid certificate owner")
	}
	stored, err := readVersion(root, id, 0, false)
	if err != nil {
		return StoredCertificate{}, err
	}
	stored.InboundID = inboundID
	raw, err := json.Marshal(stored)
	if err != nil {
		return StoredCertificate{}, err
	}
	directory := filepath.Join(root, id)
	file, err := os.CreateTemp(directory, ".binding-*")
	if err != nil {
		return StoredCertificate{}, err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(raw)
	syncErr := file.Sync()
	closeErr := file.Close()
	if err := errors.Join(writeErr, syncErr, closeErr); err != nil {
		return StoredCertificate{}, err
	}
	if err := os.Rename(file.Name(), filepath.Join(directory, "metadata.json")); err != nil {
		return StoredCertificate{}, err
	}
	return Read(root, id, inboundID)
}

func ReadByPath(root, certFile string) (StoredCertificate, error) {
	relative, err := filepath.Rel(root, certFile)
	if err != nil || filepath.Base(relative) != "certificate.pem" {
		return StoredCertificate{}, errors.New("not a managed certificate path")
	}
	id := filepath.Dir(relative)
	if parsed, err := uuid.Parse(id); err != nil || parsed.String() != id {
		return StoredCertificate{}, errors.New("not a managed certificate ID")
	}
	data, err := os.ReadFile(filepath.Join(root, id, "metadata.json"))
	if err != nil {
		return StoredCertificate{}, err
	}
	var metadata StoredCertificate
	if err := json.Unmarshal(data, &metadata); err != nil {
		return StoredCertificate{}, err
	}
	return Read(root, id, metadata.InboundID)
}
