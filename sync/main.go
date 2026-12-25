package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Println("Usage: asa-sync <command>")
		fmt.Println("Commands: start, install, uninstall")
		os.Exit(1)
	}

	switch os.Args[1] {
	case "start":
		cfg, err := loadConfig()
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error loading config: %v\n", err)
			os.Exit(1)
		}
		origin, err := extensionOrigin(cfg)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error finding the extension: %v\n", err)
			os.Exit(1)
		}
		token, err := loadToken(serviceDir())
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error loading token: %v\n", err)
			os.Exit(1)
		}
		if err := makePrivate(cfg.FilePath); err != nil {
			fmt.Fprintf(os.Stderr, "Error restricting the sync file: %v\n", err)
		}
		fmt.Printf("Starting Asa sync service on port %d\n", cfg.Port)
		fmt.Printf("Sync file: %s\n", cfg.FilePath)
		fmt.Printf("Extension: %s\n", origin)
		if err := startServer(cfg, origin, token); err != nil {
			fmt.Fprintf(os.Stderr, "Error serving: %v\n", err)
			os.Exit(1)
		}
	case "install":
		if err := installService(); err != nil {
			fmt.Fprintf(os.Stderr, "Error installing service: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("Service installed for auto-start.")
	case "uninstall":
		if err := uninstallService(); err != nil {
			fmt.Fprintf(os.Stderr, "Error uninstalling service: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("Service removed from auto-start.")
	default:
		fmt.Fprintf(os.Stderr, "Unknown command: %s\n", os.Args[1])
		os.Exit(1)
	}
}
