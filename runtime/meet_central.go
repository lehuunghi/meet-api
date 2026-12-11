package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
)

type centralSiteConfig struct {
	ID        string `json:"id"`
	Domain    string `json:"domain"`
	Enabled   bool   `json:"enabled"`
	Revision  int    `json:"revision"`
	AppID     string `json:"appId"`
	Recording struct {
		Mode          string `json:"mode"`
		RetentionDays int    `json:"retentionDays"`
		Storage       *struct {
			Account string `json:"account"`
			Bucket  string `json:"bucket"`
			Access  string `json:"access"`
			Secret  string `json:"secret"`
		} `json:"storage"`
		Recorder *struct {
			Origin string `json:"origin"`
			Token  string `json:"token"`
		} `json:"recorder"`
	} `json:"recording"`
}

func (a *app) centralSetupClosed(req *http.Request) bool {
	if os.Getenv("MEET_CENTRAL_URL") == "" {
		return false
	}
	var exists bool
	err := a.db.QueryRowContext(req.Context(), "SELECT EXISTS (SELECT 1 FROM schools)").Scan(&exists)
	return err != nil || exists
}

func centralConfig() (centralSiteConfig, error) {
	var config centralSiteConfig
	raw, err := os.ReadFile(os.Getenv("MEET_CENTRAL_CONFIG"))
	if err != nil {
		return config, err
	}
	err = json.Unmarshal(raw, &config)
	if err == nil && (config.ID == "" || config.AppID == "" || config.Revision < 1) {
		err = errors.New("invalid central site config")
	}
	return config, err
}

func loadSettings() (systemSettings, error) {
	settings, err := loadLocalSettings()
	if err != nil || os.Getenv("MEET_CENTRAL_URL") == "" {
		return settings, err
	}
	config, err := centralConfig()
	if err != nil {
		return settings, err
	}
	if settings.Platform == "" {
		settings.Platform = "school"
	}
	settings.SFU = []sfuProvider{{
		ID: "meet-api", Name: "Meet API", AppID: config.AppID,
		Secret: "central-managed", Weight: 1, Enabled: config.Enabled,
	}}
	settings.RecordingMode = config.Recording.Mode
	settings.Retention = config.Recording.RetentionDays
	settings.R2 = r2Settings{}
	if storage := config.Recording.Storage; storage != nil {
		settings.R2 = r2Settings{Enabled: true, Account: storage.Account, Bucket: storage.Bucket, Access: storage.Access, Secret: storage.Secret}
	}
	settings.CloudRecording = cloudRecordingSettings{}
	if recorder := config.Recording.Recorder; recorder != nil {
		settings.CloudRecording = cloudRecordingSettings{Origin: recorder.Origin, Site: config.ID, Token: recorder.Token}
	}
	return settings, nil
}

func meetCloudTarget(req *http.Request) error {
	raw := os.Getenv("MEET_CENTRAL_URL")
	if raw == "" {
		return nil
	}
	base, err := url.Parse(raw)
	if err != nil || base.Scheme != "https" || base.Hostname() == "" || base.User != nil ||
		(base.Path != "" && base.Path != "/") || base.RawQuery != "" || base.Fragment != "" {
		return errors.New("invalid MEET_CENTRAL_URL")
	}
	config, err := centralConfig()
	if err != nil {
		return err
	}
	token := secret("MEET_CENTRAL_TOKEN")
	if len(token) != 64 {
		return errors.New("invalid central credentials")
	}
	req.URL.Scheme, req.URL.Host = base.Scheme, base.Host
	req.URL.Path = "/v1/sfu" + req.URL.Path[3:]
	if req.URL.RawPath != "" {
		req.URL.RawPath = "/v1/sfu" + req.URL.RawPath[3:]
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Meet-Site", config.ID)
	return nil
}
