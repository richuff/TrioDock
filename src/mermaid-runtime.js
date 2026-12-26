import mermaid from 'mermaid';

const diagram = document.getElementById('mermaid-diagram');
const source = JSON.parse(document.getElementById('mermaid-source').textContent);
const darkMode = matchMedia('(prefers-color-scheme: dark)');
const notify = payload => parent.postMessage({ type: 'triodock:mermaid', ...payload }, '*');
let generation = 0;

async function render() {
  const revision = ++generation;
  try {
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: darkMode.matches ? 'dark' : 'neutral', htmlLabels: false,
      fontFamily: 'Segoe UI, Microsoft YaHei UI, Segoe UI Emoji, sans-serif', maxTextSize: 24_000, maxEdges: 200,
      suppressErrorRendering: true,
    });
    const { svg } = await mermaid.render('triodock-mermaid-' + revision, source);
    if (revision !== generation) return;
    diagram.innerHTML = svg;
    reportHeight();
  } catch {
    if (revision === generation) notify({ failed: true });
  }
}

function reportHeight() {
  const height = Math.ceil(diagram.getBoundingClientRect().height);
  if (diagram.firstElementChild && height > 0) notify({ height });
}

new ResizeObserver(reportHeight).observe(diagram);
darkMode.addEventListener('change', render);
void render();
