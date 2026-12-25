/** Served as /staff/style.css. It lives in a .ts file, so the build copies it like all other code. */
export const STYLE = `
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #1c2430; background: #f3f5f7; }
header { display: flex; flex-wrap: wrap; gap: 8px 24px; align-items: center; padding: 12px 16px; background: #fff; border-bottom: 1px solid #cfd6de; }
header form { margin-left: auto; }
nav { display: flex; flex-wrap: wrap; gap: 4px 16px; }
a { color: #0b57a4; }
main { max-width: 760px; margin: 0 auto; padding: 16px; }
h1 { font-size: 26px; margin: 8px 0 16px; }
h2 { font-size: 20px; margin: 28px 0 8px; }
h3 { font-size: 18px; margin: 0; overflow-wrap: anywhere; }
.card { background: #fff; border: 1px solid #cfd6de; border-radius: 8px; padding: 16px; margin: 12px 0; }
.state { margin: 0 0 8px; color: #4a5563; }
dl { margin: 8px 0; }
dl div { display: flex; gap: 8px; }
dt { flex: 0 0 110px; color: #4a5563; }
dl.wide dt { flex-basis: 200px; }
dd { margin: 0; overflow-wrap: anywhere; min-width: 0; }
blockquote { margin: 8px 0; padding: 8px 12px; border-left: 4px solid #9aa7b5; background: #f3f5f7; white-space: pre-wrap; overflow-wrap: anywhere; }
.good, .bad, .warn { padding: 10px 12px; border-radius: 6px; overflow-wrap: anywhere; }
.good { background: #e2f3e6; color: #14532d; }
.bad { background: #fde7e7; color: #7f1d1d; }
.warn { background: #fff2cc; color: #5c4300; }
.actions { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: flex-end; border-top: 1px solid #e3e8ed; padding-top: 12px; }
label { display: block; margin-top: 8px; }
input, textarea { width: 100%; min-height: 44px; padding: 8px; font: inherit; border: 1px solid #6b7785; border-radius: 6px; }
textarea { min-height: 120px; font-family: ui-monospace, monospace; }
button { min-height: 44px; padding: 8px 16px; margin-top: 8px; font: inherit; color: #1c2430; background: #fff; border: 1px solid #6b7785; border-radius: 6px; cursor: pointer; }
button.main { color: #fff; background: #0b57a4; border-color: #0b57a4; }
:focus-visible { outline: 3px solid #f59e0b; outline-offset: 2px; }
@media (max-width: 520px) { dl.wide div { display: block; } .actions form { width: 100%; } .actions button { width: 100%; } header form { margin-left: 0; } }
pre { margin: 8px 0; padding: 8px 12px; background: #f3f5f7; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
summary { min-height: 44px; padding: 10px 0; cursor: pointer; color: #0b57a4; }
small { color: #4a5563; }
label:has(input[type=checkbox]) { display: flex; align-items: center; gap: .5rem; margin-bottom: .5rem; }
input[type=checkbox] { width: 1.25rem; height: 1.25rem; min-height: 0; margin: 0; flex: none; }
`;
