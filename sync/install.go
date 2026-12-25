package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func installService() error {
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("cannot determine executable path: %w", err)
	}
	exe, err = filepath.Abs(exe)
	if err != nil {
		return err
	}

	switch runtime.GOOS {
	case "darwin":
		return installLaunchd(exe)
	case "linux":
		return installSystemd(exe)
	case "windows":
		return installWindows(exe)
	default:
		return fmt.Errorf("unsupported OS: %s", runtime.GOOS)
	}
}

func uninstallService() error {
	switch runtime.GOOS {
	case "darwin":
		return uninstallLaunchd()
	case "linux":
		return uninstallSystemd()
	case "windows":
		return uninstallWindows()
	default:
		return fmt.Errorf("unsupported OS: %s", runtime.GOOS)
	}
}

// --- macOS (launchd) ---

func launchdPlistPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Library", "LaunchAgents", "com.asa.sync.plist")
}

func installLaunchd(exe string) error {
	plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.asa.sync</string>
    <key>ProgramArguments</key>
    <array>
        <string>%s</string>
        <string>start</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/asa-sync.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/asa-sync.err</string>
</dict>
</plist>`, exe)

	path := launchdPlistPath()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	if err := os.WriteFile(path, []byte(plist), 0644); err != nil {
		return err
	}
	return exec.Command("launchctl", "load", path).Run()
}

func uninstallLaunchd() error {
	path := launchdPlistPath()
	exec.Command("launchctl", "unload", path).Run()
	return os.Remove(path)
}

// --- Linux (systemd) ---

func systemdServicePath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "systemd", "user", "asa-sync.service")
}

func installSystemd(exe string) error {
	unit := fmt.Sprintf(`[Unit]
Description=Asa Sync Service
After=network.target

[Service]
ExecStart=%s start
Restart=on-failure

[Install]
WantedBy=default.target
`, exe)

	path := systemdServicePath()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	if err := os.WriteFile(path, []byte(unit), 0644); err != nil {
		return err
	}
	exec.Command("systemctl", "--user", "daemon-reload").Run()
	return exec.Command("systemctl", "--user", "enable", "--now", "asa-sync").Run()
}

func uninstallSystemd() error {
	exec.Command("systemctl", "--user", "disable", "--now", "asa-sync").Run()
	return os.Remove(systemdServicePath())
}

// --- Windows ---

func windowsShortcutPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "asa-sync.bat")
}

func installWindows(exe string) error {
	bat := fmt.Sprintf("@echo off\nstart \"\" \"%s\" start\n", exe)
	path := windowsShortcutPath()
	return os.WriteFile(path, []byte(bat), 0644)
}

func uninstallWindows() error {
	return os.Remove(windowsShortcutPath())
}
