import { useEffect, useState } from 'react';
import type { Compiler, ProjectConfig, ProjectInfo, SpellStatus } from '../api';
import type { Theme } from '../App';
import { EDITOR_THEMES, FONT_SIZE_RANGE, LINE_HEIGHTS, normalizeAppearance } from '../editorThemes';
import type { CompileState } from '../useCompile';
import { SpellSettingsSection } from './SpellSettings';

export interface Settings {
  autoCompile: boolean;
  stopOnFirstError: boolean;
  /** 0 = no limit. */
  timeLimitSec: number;
  /** Quiet time after which a history snapshot is taken. */
  historyIdleMinutes: number;
  /** Show the editing toolbar above the editor (on unless set to false). */
  toolbar?: boolean;
  /** Editor appearance, kept for every project. */
  editorTheme?: string;
  fontSize?: number;
  lineHeight?: number;
}

interface Props {
  project: ProjectInfo;
  texFiles: string[];
  compile: CompileState;
  settings: Settings;
  saveError: string | null;
  theme: Theme;
  onSettings(settings: Settings): void;
  onConfigure(patch: Partial<ProjectConfig>): void;
  onCompile(): void;
  onStop(): void;
  onToggleSidebar(): void;
  historyOpen: boolean;
  onToggleHistory(): void;
  onExport(): void;
  onWordCount(): void;
  spellStatus: SpellStatus | null;
  /** Spelling settings that apply to every project were saved. */
  onSpellChanged(): void;
  onToggleSpell(): void;
  onEditDictionary(): void;
}

export const ENGINES: Record<Compiler, string> = {
  pdflatex: 'pdfLaTeX',
  latex: 'LaTeX',
  xelatex: 'XeLaTeX',
  lualatex: 'LuaLaTeX',
};

function Status({ compile }: { compile: CompileState }) {
  const [now, setNow] = useState(Date.now());
  const running = compile.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [running]);

  const seconds = ((compile.durationMs ?? 0) / 1000).toFixed(1);
  const text = {
    idle: '',
    running: `Compiling… ${Math.max(0, Math.floor((now - (compile.startedAt ?? now)) / 1000))} s`,
    success: `Compiled in ${seconds} s`,
    failed: compile.durationMs ? `Errors after ${seconds} s` : 'Compile failed',
    cancelled: 'Stopped',
    timeout: 'Time limit reached',
  }[compile.status];

  return <span className={`status ${compile.status}`} role="status">{text}</span>;
}

export function TopBar(props: Props) {
  const { project, compile, settings } = props;
  const { config, texYear } = project;
  const set = (patch: Partial<Settings>) => props.onSettings({ ...settings, ...patch });
  const appearance = normalizeAppearance({ theme: settings.editorTheme, fontSize: settings.fontSize, lineHeight: settings.lineHeight });
  const years = Array.from({ length: Number(texYear) - 2019 }, (_, i) => String(Number(texYear) - i));
  if (!years.includes(config.texliveVersion)) years.push(config.texliveVersion);

  return (
    <header className="topbar">
      <button onClick={props.onToggleSidebar} title="Files (Ctrl+B)" aria-label="Toggle file sidebar">☰</button>
      <a href="#/" className="muted">Projects</a>
      <strong className="project-name">{project.id}</strong>

      <button className="primary" onClick={props.onCompile} title="Ctrl+Enter">Recompile</button>
      {compile.status === 'running' && <button onClick={props.onStop}>Stop</button>}
      <Status compile={compile} />
      {props.saveError && <span className="status failed" title={props.saveError}>Not saved</span>}

      <span className="spacer" />

      <label>
        <input type="checkbox" checked={settings.autoCompile} onChange={(e) => set({ autoCompile: e.target.checked })} />
        Auto-compile
      </label>
      <select
        aria-label="Compiler"
        value={config.compiler}
        onChange={(e) => props.onConfigure({ compiler: e.target.value as Compiler })}
      >
        {Object.entries(ENGINES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <select
        aria-label="Main document"
        value={config.mainDocument}
        onChange={(e) => props.onConfigure({ mainDocument: e.target.value })}
      >
        {!props.texFiles.includes(config.mainDocument) && <option value={config.mainDocument}>{config.mainDocument}</option>}
        {props.texFiles.map((file) => <option key={file} value={file}>{file}</option>)}
      </select>

      <button aria-pressed={props.historyOpen} onClick={props.onToggleHistory}>History</button>
      <button onClick={props.onWordCount} title="Words in the main document and what it includes">Word count</button>
      <button onClick={props.onExport} title="Download a ZIP for Overleaf">Export</button>

      <details className="settings">
        <summary className="button">
          Settings{config.texliveVersion !== texYear || config.trusted === false ? ' ⚠' : ''}
        </summary>
        <div className="settings-panel">
          <label>
            <input type="checkbox" checked={props.theme.dark} onChange={(e) => props.theme.setDark(e.target.checked)} />
            Dark mode
          </label>
          <label>
            <input type="checkbox" checked={settings.toolbar !== false} onChange={(e) => set({ toolbar: e.target.checked })} />
            Editing toolbar
          </label>
          <fieldset className="appearance">
            <legend>Editor appearance</legend>
            <label>
              Theme
              <select value={appearance.theme} onChange={(e) => set({ editorTheme: e.target.value })}>
                <optgroup label="Light">
                  {EDITOR_THEMES.filter((t) => !t.dark).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </optgroup>
                <optgroup label="Dark">
                  {EDITOR_THEMES.filter((t) => t.dark).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </optgroup>
              </select>
            </label>
            <label>
              Font size (px)
              <input
                type="number"
                aria-label="Font size"
                min={FONT_SIZE_RANGE.min}
                max={FONT_SIZE_RANGE.max}
                value={settings.fontSize ?? appearance.fontSize}
                onChange={(e) => set({ fontSize: Number(e.target.value) || undefined })}
                onBlur={() => set({ fontSize: appearance.fontSize })}
              />
            </label>
            <label>
              Line height
              <select
                aria-label="Line height"
                value={appearance.lineHeight}
                onChange={(e) => set({ lineHeight: Number(e.target.value) })}
              >
                {[...new Set([...LINE_HEIGHTS, appearance.lineHeight])].sort().map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
            </label>
          </fieldset>
          <label>
            <input
              type="checkbox"
              checked={settings.stopOnFirstError}
              onChange={(e) => set({ stopOnFirstError: e.target.checked })}
            />
            Stop on first error
          </label>
          <label>
            Time limit (seconds)
            <input
              type="number"
              min="0"
              placeholder="none"
              value={settings.timeLimitSec || ''}
              onChange={(e) => set({ timeLimitSec: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
          <label>
            Snapshot after idle (min)
            <input
              type="number"
              min="1"
              placeholder="20"
              value={settings.historyIdleMinutes || ''}
              onChange={(e) => set({ historyIdleMinutes: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
          <label>
            TeX Live version
            <select value={config.texliveVersion} onChange={(e) => props.onConfigure({ texliveVersion: e.target.value })}>
              {years.map((year) => <option key={year}>{year}</option>)}
            </select>
          </label>
          <p className={config.texliveVersion === texYear ? 'muted' : 'warning-count'}>
            Installed here: TeX Live {texYear}
            {config.texliveVersion !== texYear && ', so output may differ from Overleaf'}
          </p>
          <label>
            <input
              type="checkbox"
              checked={config.trusted === true}
              onChange={(e) => props.onConfigure({ trusted: e.target.checked })}
            />
            Trusted (shell escape and latexmkrc)
          </label>
          <SpellSettingsSection
            config={config}
            status={props.spellStatus}
            enabled={config.spellcheck === true}
            onToggle={props.onToggleSpell}
            onLanguage={(language) => props.onConfigure({ language })}
            onChanged={props.onSpellChanged}
            onEditDictionary={props.onEditDictionary}
          />
        </div>
      </details>
    </header>
  );
}
