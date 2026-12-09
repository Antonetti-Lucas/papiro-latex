import { useEffect, useState } from 'react';
import { api, type ProjectConfig, type SpellSettings, type SpellStatus } from '../api';
import { SPELL_LANGUAGES } from '../spellLanguages';
import { describeSpell } from '../useSpellStatus';

interface Props {
  config: ProjectConfig;
  status: SpellStatus | null;
  /** The check is on for this project; the switch is also in the editing toolbar. */
  enabled: boolean;
  onToggle(): void;
  /** Changes the project's language. */
  onLanguage(language: string): void;
  /** App-wide settings were saved, so the open file should be checked again. */
  onChanged(): void;
  onEditDictionary(): void;
}

/** The spelling and grammar part of the Settings panel. */
export function SpellSettingsSection({ config, status, enabled, onToggle, onLanguage, onChanged, onEditDictionary }: Props) {
  const [settings, setSettings] = useState<SpellSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState('');
  const [java, setJava] = useState('');

  useEffect(() => {
    api
      .spellSettings()
      .then((saved) => {
        setSettings(saved);
        setFolder(saved.languagetoolPath);
        setJava(saved.javaPath);
      })
      .catch((failure) => setError((failure as Error).message));
  }, []);

  const save = async (patch: Partial<SpellSettings>) => {
    try {
      setError(null);
      const saved = await api.saveSpellSettings(patch);
      setSettings(saved);
      setFolder(saved.languagetoolPath);
      setJava(saved.javaPath);
      onChanged();
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  const problem = status && (status.state === 'error' || (status.state === 'off' && !status.installed));
  return (
    <fieldset className="spell-settings">
      <legend>Spelling and grammar</legend>
      <label>
        <input type="checkbox" checked={enabled} onChange={onToggle} />
        Check spelling and grammar
      </label>
      <label>
        Language
        <select value={config.language} onChange={(e) => onLanguage(e.target.value)}>
          {SPELL_LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          {!SPELL_LANGUAGES.some(([code]) => code === config.language) && <option>{config.language}</option>}
        </select>
      </label>
      <label>
        <input type="checkbox" checked={settings?.style === true} disabled={!settings} onChange={(e) => void save({ style: e.target.checked })} />
        Style suggestions
      </label>
      <label>
        <input type="checkbox" checked={settings?.picky === true} disabled={!settings} onChange={(e) => void save({ picky: e.target.checked })} />
        Picky rules
      </label>
      <label>
        LanguageTool folder
        <input
          value={folder}
          placeholder="tools/languagetool (default)"
          onChange={(e) => setFolder(e.target.value)}
          onBlur={() => folder !== settings?.languagetoolPath && void save({ languagetoolPath: folder })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </label>
      <label>
        Java (optional)
        <input
          value={java}
          placeholder="java on the PATH"
          onChange={(e) => setJava(e.target.value)}
          onBlur={() => java !== settings?.javaPath && void save({ javaPath: java })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </label>
      <p className={problem ? 'warning-count' : 'muted'}>
        {describeSpell(status)}
        {status?.state === 'off' && !status.installed && (
          <>
            . Run <code>npm run setup:languagetool</code> in the app folder to download it once (about 250 MB), or enter the
            folder of an existing install above.
          </>
        )}
      </p>
      {error && <p className="warning-count">{error}</p>}
      <button type="button" onClick={onEditDictionary}>Edit dictionary…</button>
    </fieldset>
  );
}
