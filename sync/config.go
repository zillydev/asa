package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type Config struct {
	FilePath string `json:"filePath"`
	Port     int    `json:"port"`
	// ExtensionID is only needed when the browser loads the extension from a folder other than the one above the binary.
	ExtensionID string `json:"extensionId,omitempty"`
}

func defaultConfig() Config {
	home, _ := os.UserHomeDir()
	return Config{
		FilePath: filepath.Join(home, "Documents", "asa-suggestions.json"),
		Port:     19532,
	}
}

func serviceDir() string {
	exe, _ := os.Executable()
	return filepath.Dir(exe)
}

func configPath() string {
	return filepath.Join(serviceDir(), "config.json")
}

func extensionOrigin(cfg Config) (string, error) {
	id := cfg.ExtensionID
	if id == "" {
		dir, err := filepath.EvalSymlinks(filepath.Dir(serviceDir()))
		if err != nil {
			return "", err
		}
		id = unpackedExtensionID(dir)
	}
	return "chrome-extension://" + id, nil
}

// unpackedExtensionID follows Chromium: the first 16 bytes of the folder path's SHA-256, in hex with a-p as digits.
func unpackedExtensionID(dir string) string {
	sum := sha256.Sum256([]byte(dir))
	return strings.Map(func(digit rune) rune {
		if digit >= 'a' {
			return digit - 'a' + 'k'
		}
		return digit - '0' + 'a'
	}, hex.EncodeToString(sum[:16]))
}

// loadToken keeps the secret inside the extension's folder: the extension can fetch it from there, web pages cannot.
func loadToken(dir string) (string, error) {
	path := filepath.Join(dir, "token")
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		secret := make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			return "", err
		}
		token := hex.EncodeToString(secret)
		return token, writeFileAtomic(path, []byte(token))
	}
	if err != nil {
		return "", err
	}
	// A token file provisioned by hand may be readable by other users.
	if err := os.Chmod(path, 0600); err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(data))
	if len(token) < 32 {
		return "", fmt.Errorf("%s is too short; delete it to get a new one", path)
	}
	return token, nil
}

func loadConfig() (Config, error) {
	cfg := defaultConfig()
	data, err := os.ReadFile(configPath())
	if err != nil {
		if os.IsNotExist(err) {
			saveConfig(cfg)
			return cfg, nil
		}
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return defaultConfig(), err
	}
	return cfg, nil
}

func saveConfig(cfg Config) error {
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(configPath(), data, 0644)
}
