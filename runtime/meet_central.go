package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/redis/go-redis/v9"
)

type centralRecorder struct {
	Origin string `json:"origin"`
	Token  string `json:"token"`
}

type centralSiteConfig struct {
	ID          string `json:"id"`
	Domain      string `json:"domain"`
	Enabled     bool   `json:"enabled"`
	LiveEnabled *bool  `json:"liveEnabled"`
	Revision    int    `json:"revision"`
	AppID       string `json:"appId"`
	SFUs        []struct {
		AppID   string `json:"appId"`
		Weight  int    `json:"weight"`
		Enabled bool   `json:"enabled"`
	} `json:"sfus"`
	Recording struct {
		Mode          string `json:"mode"`
		RetentionDays int    `json:"retentionDays"`
		Storage       *struct {
			Account string `json:"account"`
			Bucket  string `json:"bucket"`
			Access  string `json:"access"`
			Secret  string `json:"secret"`
		} `json:"storage"`
		Recorder  *centralRecorder  `json:"recorder"`
		Recorders []centralRecorder `json:"recorders"`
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
	if err == nil && (config.ID == "" || config.Revision < 1 || (config.SFUs == nil && config.AppID == "")) {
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
	settings.SFU = nil
	if config.SFUs == nil && config.AppID != "" {
		settings.SFU = []sfuProvider{{ID: "meet-api", Name: "Meet API", AppID: config.AppID,
			Secret: "central-managed", Weight: 1, Enabled: config.Enabled}}
	}
	live := config.Enabled
	if config.LiveEnabled != nil {
		live = *config.LiveEnabled
	}
	for i, provider := range config.SFUs {
		id := "meet-api"
		if i != 0 {
			id += "-" + digest(provider.AppID)[:20]
		}
		settings.SFU = append(settings.SFU, sfuProvider{ID: id, Name: provider.AppID, AppID: provider.AppID,
			Secret: "central-managed", Weight: provider.Weight, Enabled: live && provider.Enabled})
	}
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

func (a *app) meetRecorder(ctx context.Context, meeting string, primary cloudRecordingSettings, assign bool) cloudRecordingSettings {
	if os.Getenv("MEET_CENTRAL_URL") == "" {
		return primary
	}
	config, err := centralConfig()
	if err != nil || len(config.Recording.Recorders) < 2 {
		return primary
	}
	key := "meet-cloud-recorder:" + meeting
	origin, err := a.cache.Get(ctx, key).Result()
	if errors.Is(err, redis.Nil) {
		if !assign {
			return primary
		}
		// Keep existing recorder jobs on the original endpoint when the pool is expanded.
		origin = primary.Origin
		if a.cache.Exists(ctx, "cloud-recording-state:"+meeting).Val() == 0 {
			score := ""
			for _, node := range config.Recording.Recorders {
				if next := digest(meeting + ":" + node.Origin); next > score {
					score, origin = next, node.Origin
				}
			}
		}
		created, err := a.cache.SetNX(ctx, key, origin, 48*time.Hour).Result()
		if err != nil {
			return cloudRecordingSettings{}
		}
		if !created {
			origin = a.cache.Get(ctx, key).Val()
		}
	} else if err != nil {
		return cloudRecordingSettings{}
	}
	for _, node := range config.Recording.Recorders {
		if node.Origin == origin {
			return cloudRecordingSettings{Origin: node.Origin, Site: config.ID, Token: node.Token}
		}
	}
	return cloudRecordingSettings{}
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
