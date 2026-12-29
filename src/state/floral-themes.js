import wisteriaWall from '../assets/themes/wisteria.webp';
import sakuraWall from '../assets/themes/sakura.webp';
import irisWall from '../assets/themes/iris.webp';
import gardeniaWall from '../assets/themes/gardenia.webp';
import lotusWall from '../assets/themes/lotus.webp';
import osmanthusWall from '../assets/themes/osmanthus.webp';

export const ENGINE_DEFAULT_FLORAL = {
  antigravity: 'wisteria',
  claude: 'sakura',
  codex: 'iris',
  opencode: 'gardenia',
  codebuddy: 'lotus',
  deepseek: 'osmanthus',
};

export const FLORAL_THEMES = [
  {
    id: 'wisteria',
    name: '藤紫',
    flower: '紫藤花',
    engine: 'antigravity',
    desc: '参考 Antigravity 紫藤花 · 柔紫雾光',
    accent: '#7359B8',
    tint: '#F4EFFB',
    darkTint: '#242033',
    wallpaper: wisteriaWall,
  },
  {
    id: 'sakura',
    name: '绯樱',
    flower: '樱花',
    engine: 'claude',
    desc: '暖杏珍珠 · 柔绯花影',
    accent: '#C96E5B',
    tint: '#FBF1EC',
    darkTint: '#2E2223',
    wallpaper: sakuraWall,
  },
  {
    id: 'iris',
    name: '雾鸢',
    flower: '鸢尾玉兰',
    engine: 'codex',
    desc: '瓷白雾蓝 · 清雅玉兰',
    accent: '#5B72B8',
    tint: '#EEF2FC',
    darkTint: '#212636',
    wallpaper: irisWall,
  },
  {
    id: 'gardenia',
    name: '青栀',
    flower: '栀子花',
    engine: 'opencode',
    desc: '青瓷素白 · 嫩叶茶青',
    accent: '#508968',
    tint: '#EDF6F0',
    darkTint: '#1E2A23',
    wallpaper: gardeniaWall,
  },
  {
    id: 'lotus',
    name: '清铃',
    flower: '铃兰',
    engine: 'codebuddy',
    desc: '碧玉晨露 · 晶莹铃兰',
    accent: '#2C9685',
    tint: '#EBF7F4',
    darkTint: '#1C2A28',
    wallpaper: lotusWall,
  },
  {
    id: 'osmanthus',
    name: '金桂',
    flower: '桂花',
    engine: 'deepseek',
    desc: '暖玉鎏金 · 疏影金桂',
    accent: '#B57B2A',
    tint: '#FBF5E8',
    darkTint: '#2A2318',
    wallpaper: osmanthusWall,
  },
];

export const FLORAL_THEME_MAP = Object.fromEntries(FLORAL_THEMES.map(item => [item.id, item]));

export function resolveFloralTheme(colorThemePref, agent) {
  if (colorThemePref && colorThemePref !== 'auto' && FLORAL_THEME_MAP[colorThemePref]) {
    return FLORAL_THEME_MAP[colorThemePref];
  }
  const fallbackId = (agent && ENGINE_DEFAULT_FLORAL[agent]) || 'wisteria';
  return FLORAL_THEME_MAP[fallbackId] || FLORAL_THEMES[0];
}
