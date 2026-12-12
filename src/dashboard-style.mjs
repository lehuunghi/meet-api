export const dashboardStyles = `
:root {
  color-scheme: light;
  --ink: #182522;
  --muted: #515f5b;
  --line: #cdd7d3;
  --paper: #f5f7f6;
  --surface: #fff;
  --rail: #0f372f;
  --rail-active: #28634f;
  --brand: #165e42;
  --brand-dark: #104a34;
  --soft: #e0efe6;
  --radius: 4px;
  font: 15px/1.5 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: var(--ink);
  background: var(--paper);
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; min-height: 100dvh; }
h1, h2, h3, p { margin: 0; }
h1 { font-size: clamp(1.75rem, 3vw, 2.25rem); font-weight: 650; line-height: 1.15; letter-spacing: -.035em; }
h2 { font-size: 1.25rem; line-height: 1.3; overflow-wrap: anywhere; }
h3 { font-size: 1rem; }
a { color: var(--brand-dark); }
a:hover { text-decoration-thickness: 2px; }
button, input, select { font: inherit; }
button, .button {
  min-height: 40px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--ink);
  padding: 8px 12px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
}
button:hover, .button:hover { background: var(--soft); }
button:disabled { opacity: .62; cursor: wait; }
button.primary { background: var(--brand); border-color: var(--brand); color: #fff; }
button.primary:hover { background: var(--brand-dark); }
button.quiet { background: transparent; border-color: transparent; }
button.quiet:hover { background: var(--soft); }
button.secondary { border-color: #869f94; color: var(--brand-dark); }
:focus-visible { outline: 2px solid var(--brand); outline-offset: 3px; }
.visually-hidden {
  position: absolute; inline-size: 1px; block-size: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;
}

.topbar { position: relative; background: var(--rail); color: #f4f9f5; }
.top-inner { display: flex; align-items: center; min-height: 64px; padding: 12px 24px; gap: 16px; }
.brand { color: #fff; font-size: 1.55rem; font-weight: 700; letter-spacing: -.035em; text-decoration: none; white-space: nowrap; }
.topbar :focus-visible { outline-color: #c1ebd5; }
nav { display: grid; gap: 4px; width: 100%; }
.tab {
  display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 8px 12px;
  color: #f4f9f5; background: transparent; border: 0; text-align: left; white-space: nowrap;
}
.tab[aria-current="page"], .tab:hover { background: var(--rail-active); }
.nav-icon { position: relative; display: inline-block; flex: none; inline-size: 16px; block-size: 16px; }
.nav-icon::before, .nav-icon::after { content: ""; position: absolute; }
[data-icon="website"] { border: 1.5px solid currentColor; border-radius: 50%; }
[data-icon="website"]::before { inset: -1px 3px; border: solid currentColor; border-width: 0 1px; border-radius: 50%; }
[data-icon="website"]::after { inset: 6px 0 auto; border-top: 1px solid currentColor; }
[data-icon="backup"] { border: 1.5px solid currentColor; border-radius: 50% / 25%; }
[data-icon="backup"]::before, [data-icon="backup"]::after { inset-inline: -1px; height: 4px; border-bottom: 1px solid currentColor; border-radius: 0 0 50% 50%; }
[data-icon="backup"]::before { top: 0; }
[data-icon="backup"]::after { top: 5px; }
[data-icon="settings"] {
  background: linear-gradient(currentColor, currentColor) 0 4px / 100% 1.5px no-repeat,
    linear-gradient(currentColor, currentColor) 0 10px / 100% 1.5px no-repeat;
}
[data-icon="settings"]::before, [data-icon="settings"]::after { width: 4px; height: 4px; border: 1px solid currentColor; border-radius: 2px; background: var(--rail); }
[data-icon="settings"]::before { top: 2px; left: 3px; }
[data-icon="settings"]::after { top: 8px; right: 3px; }
[data-icon="account"]::before { top: 0; left: 5px; width: 6px; height: 6px; border: 1.5px solid currentColor; border-radius: 50%; }
[data-icon="account"]::after { inset: auto 1px 0; height: 7px; border: 1.5px solid currentColor; border-radius: 6px 6px 2px 2px; }

.header-actions { position: absolute; z-index: 2; inset: 12px 16px auto auto; }
.header-actions summary {
  display: grid; place-items: center; width: 40px; height: 40px;
  list-style: none; cursor: pointer; border-radius: var(--radius); background: var(--brand-dark); color: #fff;
}
.header-actions summary::-webkit-details-marker { display: none; }
.header-actions[open] summary, .header-actions summary:hover { background: var(--rail-active); }
.account-menu {
  position: absolute; top: calc(100% + 8px); right: 0; min-width: 172px; padding: 4px; display: grid;
  background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: 0 8px 20px #17282114;
}
.account-menu button { text-align: left; white-space: nowrap; }
.account-menu :focus-visible { outline-color: var(--brand); outline-offset: -2px; }
main { min-width: 0; width: 100%; max-width: 1600px; margin-inline: auto; padding: 24px 16px 48px; }
.dashboard-ready .top-inner { flex-wrap: wrap; }
.dashboard-ready .top-inner .brand { margin-right: 40px; }
.dashboard-ready nav { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.dashboard-ready .tab { justify-content: center; gap: 8px; padding-inline: 4px; }
.section-head, .dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
.section-head p { color: var(--muted); margin-top: 4px; }
.actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

.panel, .login {
  background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
}
.toolbar { display: flex; gap: 8px; align-items: flex-end; padding: 16px; border-bottom: 1px solid var(--line); }
label { display: grid; gap: 4px; font-weight: 600; min-width: 0; }
input, select {
  width: 100%; min-height: 40px; border: 1px solid #94a49e; border-radius: var(--radius);
  background: var(--surface); padding: 8px 12px; color: var(--ink); font-weight: 400;
}
input[type="checkbox"] { width: 18px; height: 18px; min-height: 0; flex: none; margin: 0; accent-color: var(--brand); }
label.check { display: flex; gap: 8px; align-items: center; min-height: 32px; }
.search-label { width: min(100%, 340px); }

#websites .section-head { min-height: 56px; margin-bottom: 0; border-bottom: 1px solid var(--line); }
.site-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-block: 24px; }
.site-toolbar .primary > span { margin-right: 4px; font-size: 1.15em; font-weight: 500; }
.site-search { position: relative; min-width: 0; flex: 1 1 240px; max-width: 400px; }
.site-search input { padding-left: 40px; min-height: 44px; background: transparent; }
.site-search-button {
  display: grid; place-items: center; position: absolute; inset: 0 auto 0 0;
  inline-size: 40px; background: transparent; border-color: transparent; padding: 0; color: var(--muted);
}
.site-search-button:focus-visible { outline-offset: -3px; }
.search-icon { width: 12px; height: 12px; border: 1.5px solid currentColor; border-radius: 50%; position: relative; }
.search-icon::after { content: ""; position: absolute; width: 5px; height: 1.5px; right: -4px; bottom: -2px; background: currentColor; transform: rotate(45deg); }

.table-wrap { overflow: auto; }
table { width: 100%; border-collapse: collapse; text-align: left; font-size: .94rem; font-variant-numeric: tabular-nums; }
th, td { padding: 12px 16px; vertical-align: middle; border-bottom: 1px solid var(--line); }
th { font-weight: 650; color: var(--muted); background: #f1f5f3; }
.panel tr:last-child td { border-bottom: 0; }
td:first-child { font-weight: 600; overflow-wrap: anywhere; }
td button, .button { min-height: 36px; padding: 6px 12px; font-size: .92rem; }
.site-table table { font-size: 1rem; }
.site-table th { background: transparent; color: var(--ink); }
.site-table .website-row td { padding-block: 10px; }
.site-table th:first-child, .site-table td:first-child { width: 30%; }
.site-table th:last-child, .website-row td:last-child { text-align: right; }
.site-version { display: grid; gap: 4px; }
.version-id { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: .92em; }
.version-state { color: var(--muted); font-size: .82rem; }
.website-row.is-expanded { background: var(--soft); }
.website-row.is-expanded td { border-bottom-color: transparent; }
.website-toggle {
  display: inline-flex; align-items: center; text-align: left; gap: 12px; max-width: 100%;
  min-height: 44px; padding: 4px; margin-left: -4px; background: transparent; border-color: transparent;
  font: 600 1rem/1.4 ui-monospace, "Cascadia Mono", Consolas, monospace; overflow-wrap: anywhere;
}
.website-toggle:hover { color: var(--brand-dark); }
.chevron {
  display: inline-block; width: 8px; height: 8px; flex: none; border: solid currentColor;
  border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); margin: 0 4px;
}
.website-toggle[aria-expanded="true"] .chevron { transform: rotate(45deg); }
button.site-details { border-color: #648b78; background: transparent; color: var(--brand-dark); }
button.site-details:hover { background: var(--soft); }

.website-extras td { padding: 8px 16px 12px; font-weight: 400; }
.website-quick { background: var(--soft); border-radius: var(--radius); padding: 8px 12px; }
.quick-form { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; }
.quick-options { min-width: 0; flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 0 24px; margin: 0; padding: 0; border: 0; }
.quick-options label { flex-direction: row-reverse; justify-content: flex-end; gap: 12px; min-height: 40px; font-weight: 500; }
.quick-options label + label { padding-left: 24px; border-left: 1px solid #b5ccbe; }
.quick-form .actions { margin-left: auto; }
.quick-form .actions:not(:has(button:not([hidden]))) { display: none; }
.quick-form .quick-feedback { flex-basis: 100%; margin: 0; padding-block: 4px; }

.status {
  display: inline-flex; align-items: baseline; gap: 8px; padding: 4px 8px; border-radius: var(--radius);
  font-size: .86rem; font-weight: 600; color: #334d43; background: #e7eee9;
}
.status::before { content: ""; inline-size: 7px; block-size: 7px; align-self: center; flex: none; border-radius: 50%; background: currentColor; }
.status.ok { background: #e3f2e7; color: #215f38; }
.status.warn { background: #f9edd0; color: #754a0c; }
.status.off { background: #f7e5e3; color: #8c3330; }
.muted, .hint, .empty { color: var(--muted); }
.empty, .panel-end { padding: 16px; }
.panel-end:not(:has(button:not([hidden]))) { display: none; }
.login { max-width: 440px; margin: 40px auto; padding: 24px; }
.login h1 { margin-bottom: 20px; font-size: 1.55rem; }
.login form, #dialog-form { display: grid; gap: 16px; }
.login button { justify-self: start; }
.feedback { color: #862e2e; font-weight: 600; font-size: .9rem; margin-top: 8px; overflow-wrap: anywhere; }
.feedback:empty { display: none; }
.feedback[data-ok="true"] { color: #185b3b; }
.main-feedback { margin-top: 16px; }

dialog {
  width: min(680px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); padding: 0;
  border: 1px solid var(--line); border-radius: var(--radius); color: var(--ink);
  box-shadow: 0 20px 52px #132d2630;
}
dialog::backdrop { background: #0d2b23a0; }
.dialog-inner { padding: 24px; }
.dialog-head { margin-bottom: 16px; }
.field-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.dialog-inner details { border: 1px solid var(--line); padding: 8px 12px; border-radius: var(--radius); }
details summary { cursor: pointer; font-weight: 600; }
.dialog-inner details .field-grid { margin: 12px 0 4px; }
.dialog-list { display: grid; gap: 8px; padding: 0; list-style: none; margin: 0; }
.dialog-list li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 8px 0; border-top: 1px solid var(--line); }
.dialog-list span { overflow-wrap: anywhere; }
.dialog-list li > span { flex: 1 1 190px; }
.resource-list, .resource-row { display: grid; gap: 8px; margin: 8px 0; }
.resource-row { border: 1px solid var(--line); padding: 8px; border-radius: var(--radius); }
.resource-row .field-grid { margin: 0; }
.dialog-inner details[open] > :is(p, label, .actions) { margin-top: 8px; }
.dialog-inner pre { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--paper); padding: 12px; border: 1px solid var(--line); border-radius: var(--radius); }
#dialog-feedback { white-space: pre-line; }
#backup-stores { margin-bottom: 12px; }
#settings > section + section { margin-top: 32px; }

@media (min-width: 1000px) {
  .dashboard-ready { display: grid; grid-template-columns: clamp(192px, 17vw, 256px) minmax(0, 1fr); }
  .dashboard-ready .topbar { display: contents; }
  .dashboard-ready .top-inner {
    position: sticky; top: 0; height: 100dvh; background: var(--rail);
    padding: 24px 16px; align-content: flex-start; align-items: flex-start; gap: 32px;
  }
  .dashboard-ready .brand { margin: 0 0 0 12px; }
  .dashboard-ready nav { grid-template-columns: 1fr; }
  .dashboard-ready .tab { justify-content: flex-start; gap: 12px; padding-inline: 12px; }
  .dashboard-ready .header-actions { top: 24px; right: 32px; }
  .dashboard-ready main { padding: 24px 32px 56px; }
  .dashboard-ready main > section > .section-head:first-child { padding-right: 56px; }
}
@media (max-width: 840px) {
  .table-wrap table, .table-wrap tbody, .table-wrap tr, .table-wrap td { display: block; }
  .table-wrap thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .table-wrap tr { padding: 12px; border-bottom: 1px solid var(--line); }
  .panel .table-wrap tr:last-child { border-bottom: 0; }
  .table-wrap td {
    display: grid; grid-template-columns: minmax(88px, 1fr) minmax(0, 1.5fr);
    align-items: start; gap: 8px; border: 0; padding: 4px 0;
  }
  .table-wrap td::before { content: attr(data-label); color: var(--muted); font-weight: 500; }
  .table-wrap td > * { justify-self: start; }
  .table-wrap td[data-label=""] { display: block; }
  .table-wrap td[data-label=""]::before { content: none; }
  .site-table th:first-child, .site-table td:first-child { width: auto; }
  .site-table .website-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; }
  .site-table .website-row td { display: block; padding: 0; }
  .site-table .website-row td::before { display: block; font-size: .82rem; }
  .site-table .website-row td:is(:first-child, :last-child)::before { display: none; }
  .site-table .website-row td:first-child { grid-column: 1 / -1; }
  .site-table .website-row td:last-child { display: grid; align-self: end; justify-content: end; }
  .site-table .website-row.is-expanded { border-bottom: 0; }
  .site-table .website-extras { padding: 0 8px 8px; }
  .website-extras td { padding: 0; }
  .website-quick { padding-inline: 8px; }
  .quick-options label + label { padding-left: 0; border: 0; }
}
@media (max-width: 520px) {
  .top-inner { padding-inline: 12px; gap: 8px; }
  .dashboard-ready .tab { min-height: 44px; font-size: .89rem; }
  .tab .nav-icon { display: none; }
  main { padding: 20px 12px 40px; }
  .section-head { align-items: flex-start; flex-direction: column; gap: 12px; }
  #websites .section-head { min-height: 48px; }
  .site-toolbar { flex-wrap: wrap; justify-content: flex-start; padding-block: 16px; }
  .site-search { flex-basis: 100%; max-width: none; }
  .site-toolbar .actions { justify-content: space-between; flex: 1; }
  .site-toolbar .quiet { padding-inline: 8px; }
  .quick-form { gap: 8px; }
  .quick-options { flex-basis: 100%; gap: 0 12px; }
  .quick-form .actions { margin-left: 4px; }
  .field-grid { grid-template-columns: 1fr; }
  .dialog-inner { padding: 16px; }
  .login { margin-block: 20px; }
}
`;
