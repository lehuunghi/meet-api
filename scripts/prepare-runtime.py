#!/usr/bin/env python3
from pathlib import Path
import shutil
import sys

root = Path(__file__).resolve().parent.parent
api = Path(sys.argv[1])


def replace(name, old, new):
    path = api / name
    text = path.read_text(encoding="utf-8")
    if text.count(old) != 1:
        raise SystemExit(f"Unexpected upstream source in {name}")
    path.write_text(text.replace(old, new), encoding="utf-8")


shutil.copyfile(root / "runtime/meet_central.go", api / "meet_central.go")
shutil.copyfile(root / "runtime/meet_central_test.go", api / "meet_central_test.go")
replace("config.go", "func loadSettings() (systemSettings, error) {", "func loadLocalSettings() (systemSettings, error) {")
replace("cloudflare.go", "\tres, e := a.client.Do(req)\n",
        "\tif e = meetCloudTarget(req); e != nil { return nil, e }\n"
        "\tclient := *a.client\n"
        "\tif req.Header.Get(\"X-Meet-Site\") != \"\" {\n"
        "\t\tclient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }\n"
        "\t}\n"
        "\tres, e := client.Do(req)\n")
replace("setup.go", "func (a *app) setupUnlock(w http.ResponseWriter, r *http.Request) {\n",
        "func (a *app) setupUnlock(w http.ResponseWriter, r *http.Request) {\n"
        "\tif a.centralSetupClosed(r) { problem(w, 403, \"Setup closed\"); return }\n")
replace("setup.go", "\t\tc, e := r.Cookie(\"meet_operator\")\n",
        "\t\tif a.centralSetupClosed(r) { problem(w, 403, \"Setup closed\"); return }\n"
        "\t\tc, e := r.Cookie(\"meet_operator\")\n")
replace("setup.go", "\tsend(w, 200, map[string]any{\"ok\": true, \"retention_days\": in.Settings.Retention,",
        "\tif schools == 0 && os.Getenv(\"MEET_CENTRAL_URL\") != \"\" { _ = os.Remove(configPath(\"setup-token\")) }\n"
        "\tsend(w, 200, map[string]any{\"ok\": true, \"retention_days\": in.Settings.Retention,")
