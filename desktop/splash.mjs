const escapeHtml = value => String(value).replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

/**
 * Self-contained page for the "Cue запускается…" window shown before the server
 * and the chat database are ready. No preload, no network: a data: URL only.
 * After `slowAfterMs` it explains where the startup log is.
 */
export function splashHtml({ logPath = '', slowAfterMs = 15000, background = '#0b0d10', foreground = '#eef0f3' } = {}) {
  const delay = Math.max(1000, Math.round(Number(slowAfterMs) || 15000))
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Cue</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;background:${background};color:${foreground};font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-user-select:none;user-select:none;-webkit-app-region:drag}
main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;box-sizing:border-box;text-align:center}
.spinner{width:22px;height:22px;border-radius:50%;border:2px solid color-mix(in srgb,${foreground} 18%,transparent);border-top-color:${foreground};animation:spin .9s linear infinite}
h1{margin:0;font-size:15px;font-weight:600}
p{margin:0;max-width:300px;font-size:12px;opacity:.62}
code{font-size:11px;word-break:break-all;-webkit-user-select:text;user-select:text;-webkit-app-region:no-drag}
#slow{display:none}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spinner{animation:none}}
</style></head><body><main role="status" aria-live="polite">
<div class="spinner" aria-hidden="true"></div>
<h1>Cue запускается…</h1>
<p id="slow">Запуск занимает больше обычного. Если окно так и не откроется, пришлите журнал запуска:<br><code>${escapeHtml(logPath)}</code></p>
</main><script>setTimeout(function(){document.getElementById('slow').style.display='block'},${delay})</script></body></html>`
}
