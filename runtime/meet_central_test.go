package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMeetCentralRoutingAndSettings(t *testing.T) {
	dir := t.TempDir()
	config := filepath.Join(dir, "central.json")
	if err := os.WriteFile(config, []byte(`{"id":"abcdef","domain":"school.edu.vn","appId":"school-sfu","enabled":true,"revision":1,"recording":{"mode":"none","retentionDays":30}}`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CONFIG_DIR", dir)
	t.Setenv("MEET_CENTRAL_URL", "https://meet-api.example.org")
	t.Setenv("MEET_CENTRAL_CONFIG", config)
	t.Setenv("MEET_CENTRAL_TOKEN", strings.Repeat("a", 64))
	request, err := http.NewRequest("POST", "https://rtc.live.cloudflare.com/v1/apps/school-sfu/sessions/new", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = meetCloudTarget(request); err != nil {
		t.Fatal(err)
	}
	if got := request.URL.String(); got != "https://meet-api.example.org/v1/sfu/apps/school-sfu/sessions/new" {
		t.Fatalf("unexpected Worker URL: %q", got)
	}
	if request.Header.Get("X-Meet-Site") != "abcdef" || request.Header.Get("Authorization") != "Bearer "+strings.Repeat("a", 64) {
		t.Fatal("site credentials were not sent to the configured Worker")
	}
	c, err := loadSettings()
	if err != nil || c.Platform != "school" || len(c.SFU) != 1 || c.SFU[0].AppID != "school-sfu" {
		t.Fatalf("invalid school settings: %v", err)
	}
}
