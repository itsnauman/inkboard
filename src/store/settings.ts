// User settings. In the extension they live in chrome.storage.local, which only
// extension pages can read (there are no content scripts, so no web page can
// reach it). On the dev server, where that API does not exist, localStorage
// stands in.

export interface Settings {
  boardLayout: 'floating' | 'side-by-side';
  apiKey: string;
  /** Analyze pages as they are read. When off, a page is analyzed only when asked. */
  autoAnalyze: boolean;
}

const DEFAULTS: Settings = { apiKey: '', autoAnalyze: true, boardLayout: 'floating' };
const KEY = 'inkboard.settings';

const extensionStorage = () => (typeof chrome !== 'undefined' && chrome.storage?.local ? chrome.storage.local : null);

export async function loadSettings(): Promise<Settings> {
  const storage = extensionStorage();
  const stored = storage ? ((await storage.get(KEY))[KEY] as Partial<Settings> | undefined) : JSON.parse(localStorage.getItem(KEY) ?? 'null');
  // Older versions also stored a model name; the model is now fixed, so only the known fields are kept.
  const settings: Settings = {
    apiKey: stored?.apiKey ?? DEFAULTS.apiKey,
    autoAnalyze: stored?.autoAnalyze ?? DEFAULTS.autoAnalyze,
    boardLayout: stored?.boardLayout === 'side-by-side' ? 'side-by-side' : DEFAULTS.boardLayout,
  };

  // Development convenience: take the key from the dev server (which reads .env) when none is set.
  // import.meta.env.DEV is false in a build, so none of this ships.
  if (import.meta.env.DEV && !settings.apiKey) {
    settings.apiKey = await fetch('/__dev/openrouter-key').then((r) => (r.ok ? r.text() : '')).catch(() => '');
  }
  return settings;
}

export async function saveSettings(settings: Settings): Promise<void> {
  const storage = extensionStorage();
  if (storage) await storage.set({ [KEY]: settings });
  else localStorage.setItem(KEY, JSON.stringify(settings));
}
