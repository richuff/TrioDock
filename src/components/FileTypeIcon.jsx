import React from 'react';

function baseName(filePath) {
  const clean = String(filePath || '').trim().replaceAll('\\', '/');
  return clean.split('/').pop()?.toLowerCase() || '';
}

function getFileExtension(name) {
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return '';
  return name.slice(idx + 1).toLowerCase();
}

function GlyphText({ color, text, fontSize = 9.5, y = 11.4, x = 8, letterSpacing = -0.3 }) {
  return (
    <text
      x={x}
      y={y}
      textAnchor="middle"
      fill={color}
      fontSize={fontSize}
      fontWeight="800"
      fontFamily="ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif"
      letterSpacing={letterSpacing}
    >
      {text}
    </text>
  );
}

function resolveGlyph(filePath) {
  const name = baseName(filePath);
  const ext = getFileExtension(name);

  // Special dotfiles / well-known filenames
  if (name === '.gitignore' || name === '.gitattributes' || name === '.gitmodules' || name === '.gitconfig' || name === '.gitkeep') {
    return (
      <>
        <rect x="3.1" y="3.1" width="9.8" height="9.8" rx="1.6" transform="rotate(45 8 8)" fill="#f05032" />
        <path d="M6.2 6.2l3.6 3.6M8 4.9v6.2" stroke="#fff" strokeWidth="1.25" strokeLinecap="round" />
        <circle cx="8" cy="4.9" r="1.05" fill="#fff" />
        <circle cx="8" cy="11.1" r="1.05" fill="#fff" />
        <circle cx="10.2" cy="8.1" r="1.05" fill="#fff" />
      </>
    );
  }
  if (name === 'dockerfile' || name.startsWith('dockerfile.') || ext === 'dockerfile') {
    return (
      <>
        <rect x="2.2" y="7.5" width="11.6" height="4.4" rx="1.8" fill="#2496ed" />
        <rect x="4" y="4.8" width="2" height="2" rx="0.35" fill="#2496ed" />
        <rect x="6.5" y="4.8" width="2" height="2" rx="0.35" fill="#2496ed" />
        <rect x="9" y="4.8" width="2" height="2" rx="0.35" fill="#2496ed" />
        <rect x="6.5" y="2.4" width="2" height="1.9" rx="0.35" fill="#38bdf8" />
        <circle cx="11.6" cy="9.5" r="0.6" fill="#fff" />
      </>
    );
  }
  if (name === '.env' || name.startsWith('.env.')) {
    return (
      <>
        <path d="M3.5 2.5h6.2l2.8 2.8v8.2a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z" fill="none" stroke="#eab308" strokeWidth="1.25" />
        <circle cx="8" cy="9.2" r="2.2" fill="none" stroke="#eab308" strokeWidth="1.25" />
      </>
    );
  }
  if (name === 'license' || name === 'license.md' || name === 'license.txt') {
    return (
      <>
        <circle cx="8" cy="6.6" r="3.4" fill="none" stroke="#d97706" strokeWidth="1.3" />
        <path d="M6.2 9.4l-.8 4.4 2.6-1.3 2.6 1.3-.8-4.4" fill="none" stroke="#d97706" strokeWidth="1.25" strokeLinejoin="round" />
      </>
    );
  }

  switch (ext) {
    // JavaScript family
    case 'js':
    case 'mjs':
    case 'cjs':
      return <GlyphText color="#e5a00d" text="JS" fontSize={9.8} y={11.6} />;
    case 'jsx':
      return (
        <>
          <ellipse cx="8" cy="8" rx="6.2" ry="2.4" fill="none" stroke="#0ea5e9" strokeWidth="1.15" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.4" transform="rotate(60 8 8)" fill="none" stroke="#0ea5e9" strokeWidth="1.15" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.4" transform="rotate(-60 8 8)" fill="none" stroke="#0ea5e9" strokeWidth="1.15" />
          <circle cx="8" cy="8" r="1.3" fill="#0ea5e9" />
        </>
      );
    // TypeScript family
    case 'ts':
    case 'mts':
    case 'cts':
      return <GlyphText color="#3178c6" text="TS" fontSize={9.8} y={11.6} />;
    case 'tsx':
      return (
        <>
          <ellipse cx="8" cy="8" rx="6.2" ry="2.4" fill="none" stroke="#3178c6" strokeWidth="1.15" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.4" transform="rotate(60 8 8)" fill="none" stroke="#3178c6" strokeWidth="1.15" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.4" transform="rotate(-60 8 8)" fill="none" stroke="#3178c6" strokeWidth="1.15" />
          <circle cx="8" cy="8" r="1.3" fill="#3178c6" />
        </>
      );
    // HTML / XML / XAML
    case 'html':
    case 'htm':
      return (
        <path
          d="M5.4 4.8L2.2 8l3.2 3.2M10.6 4.8L13.8 8l-3.2 3.2M9.2 3.4l-2.4 9.2"
          fill="none"
          stroke="#e34f26"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case 'xaml':
    case 'xml':
    case 'csproj':
    case 'props':
    case 'targets':
      return (
        <path
          d="M5.4 4.8L2.2 8l3.2 3.2M10.6 4.8L13.8 8l-3.2 3.2M9.2 3.4l-2.4 9.2"
          fill="none"
          stroke="#5b72b8"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    // CSS / Styles
    case 'css':
      return <GlyphText color="#2965f1" text="#" fontSize={12.5} y={12.3} />;
    case 'scss':
    case 'sass':
    case 'less':
      return <GlyphText color="#cf649a" text="S" fontSize={11} y={11.9} />;
    // C# / .NET
    case 'cs':
      return <GlyphText color="#0f9f8f" text="C#" fontSize={9.4} y={11.5} letterSpacing={-0.6} />;
    // C / C++
    case 'c':
    case 'h':
      return <GlyphText color="#3b82f6" text="C" fontSize={11} y={11.9} />;
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'hh':
      return <GlyphText color="#2563eb" text="C++" fontSize={7.3} y={10.8} letterSpacing={-0.6} />;
    // Python
    case 'py':
    case 'pyw':
    case 'pyi':
      return (
        <>
          <path d="M8 2.2c-2.2 0-2.1 1-2.1 1v1.8h4.2v.7H4.8s-2.4-.3-2.4 2.4c0 2.6 2 2.4 2 2.4h1.3v-1.4s-.1-1.6 1.6-1.6h3.2s1.5 0 1.5-1.5V3.6s.2-1.4-4-1.4z" fill="#3776ab" />
          <path d="M8 13.8c2.2 0 2.1-1 2.1-1V11H5.9v-.7h5.3s2.4.3 2.4-2.4c0-2.6-2-2.4-2-2.4h-1.3v1.4s.1 1.6-1.6 1.6H5.5S4 8.5 4 10v2.4s-.2 1.4 4 1.4z" fill="#eab308" />
          <circle cx="6.7" cy="3.6" r="0.55" fill="#fff" />
          <circle cx="9.3" cy="12.4" r="0.55" fill="#fff" />
        </>
      );
    // Go / Rust / Java / Kotlin / Swift / Dart / Ruby / PHP
    case 'go':
      return <GlyphText color="#00add8" text="GO" fontSize={8.8} y={11.3} letterSpacing={-0.5} />;
    case 'rs':
      return <GlyphText color="#ce412b" text="RS" fontSize={9.2} y={11.4} letterSpacing={-0.4} />;
    case 'java':
      return <GlyphText color="#ea580c" text="J" fontSize={11.2} y={12} />;
    case 'kt':
    case 'kts':
      return <GlyphText color="#7f52ff" text="KT" fontSize={9} y={11.3} letterSpacing={-0.5} />;
    case 'vue':
      return (
        <>
          <path d="M2 3.2h2.7L8 9.2l3.3-6H14L8 13.5 2 3.2z" fill="#42b883" />
          <path d="M4.7 3.2h2.1L8 5.4l1.2-2.2h2.1L8 9.2 4.7 3.2z" fill="#35495e" />
        </>
      );
    case 'svelte':
      return <GlyphText color="#ff3e00" text="S" fontSize={11.2} y={12} />;
    // JSON / YAML / TOML / INI
    case 'json':
    case 'jsonc':
    case 'json5':
      return <GlyphText color="#d97706" text="{}" fontSize={10.2} y={11.3} letterSpacing={-0.4} />;
    case 'yaml':
    case 'yml':
    case 'toml':
    case 'ini':
    case 'cfg':
    case 'conf':
      return (
        <>
          <circle cx="4.6" cy="5" r="1.2" fill="#e11d48" />
          <path d="M7.2 5h5.8" stroke="#64748b" strokeWidth="1.35" strokeLinecap="round" />
          <circle cx="4.6" cy="8.2" r="1.2" fill="#f59e0b" />
          <path d="M7.2 8.2h5.8" stroke="#64748b" strokeWidth="1.35" strokeLinecap="round" />
          <circle cx="4.6" cy="11.4" r="1.2" fill="#0ea5e9" />
          <path d="M7.2 11.4h4.2" stroke="#64748b" strokeWidth="1.35" strokeLinecap="round" />
        </>
      );
    // Markdown / Text
    case 'md':
    case 'mdx':
    case 'markdown':
      return (
        <>
          <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1.6" fill="none" stroke="#4f6bed" strokeWidth="1.25" />
          <path d="M3.9 10V6l1.7 2 1.7-2v4M10.7 6v4m0 0l-1.3-1.4m1.3 1.4l1.3-1.4" fill="none" stroke="#4f6bed" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    // Shell / PowerShell / Batch
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'ps1':
    case 'psm1':
    case 'bat':
    case 'cmd':
      return (
        <path
          d="M3.2 4.8L6.8 8l-3.6 3.2M8.2 11.2h4.6"
          fill="none"
          stroke={ext === 'ps1' || ext === 'psm1' ? '#2563eb' : '#0d9488'}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    // SQL / DB
    case 'sql':
    case 'sqlite':
    case 'db':
      return (
        <>
          <ellipse cx="8" cy="4.2" rx="4.6" ry="1.8" fill="none" stroke="#0891b2" strokeWidth="1.25" />
          <path d="M3.4 4.2v7.6c0 1 2.1 1.8 4.6 1.8s4.6-.8 4.6-1.8V4.2" fill="none" stroke="#0891b2" strokeWidth="1.25" />
          <path d="M3.4 8c0 1 2.1 1.8 4.6 1.8s4.6-.8 4.6-1.8" fill="none" stroke="#0891b2" strokeWidth="1.15" />
        </>
      );
    // Images / SVG
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'bmp':
    case 'ico':
    case 'svg':
      return (
        <>
          <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" fill="none" stroke={ext === 'svg' ? '#f59e0b' : '#a855f7'} strokeWidth="1.25" />
          <circle cx="5.6" cy="6.1" r="1.1" fill={ext === 'svg' ? '#f59e0b' : '#a855f7'} />
          <path d="M3.2 11.4l2.8-2.9 2.1 2 1.7-1.6 3 2.5" fill="none" stroke={ext === 'svg' ? '#f59e0b' : '#a855f7'} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    // PDF
    case 'pdf':
      return <GlyphText color="#dc2626" text="PDF" fontSize={7.2} y={10.8} letterSpacing={-0.5} />;
    // Default clean document icon
    default:
      return (
        <>
          <path
            d="M3.6 2.2h5.9l3 3v8.6a.9.9 0 0 1-.9.9h-8a.9.9 0 0 1-.9-.9V3.1a.9.9 0 0 1 .9-.9z"
            fill="none"
            stroke="#64748b"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path d="M9.3 2.4v3h3" fill="none" stroke="#64748b" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M5.2 8.2h5.6M5.2 10.7h4" stroke="#64748b" strokeWidth="1.1" strokeLinecap="round" />
        </>
      );
  }
}

export function FileTypeIcon({ path, size = 14, className = '' }) {
  return (
    <svg
      className={className ? `file-type-icon ${className}` : 'file-type-icon'}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      {resolveGlyph(path)}
    </svg>
  );
}
