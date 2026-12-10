import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { api, ApiError, flattenFiles, type Problem, type ProjectConfig, type ProjectInfo, type SearchMatch, type TreeNode } from './api';
import type { Theme } from './App';
import { CodeEditor, type EditorHandle, type Marker, type SpellIssue, type SpellOutcome } from './components/CodeEditor';
import { useDialog } from './components/Dialog';
import { DictionaryDialog } from './components/DictionaryDialog';
import { EditorToolbar } from './components/EditorToolbar';
import { ExportDialog } from './components/ExportDialog';
import { HistoryPanel } from './components/HistoryPanel';
import { PdfPane, type PdfHandle } from './components/PdfPane';
import { ProblemsPanel } from './components/ProblemsPanel';
import { SearchPanel } from './components/SearchPanel';
import { Sidebar } from './components/Sidebar';
import { TopBar, type Settings } from './components/TopBar';
import { WordCountDialog } from './components/WordCountDialog';
import { normalizeAppearance } from './editorThemes';
import { useProjectEvents } from './useCompile';
import { useOutline } from './useOutline';
import { useProjectIndex } from './useProjectIndex';
import { useSpellStatus } from './useSpellStatus';
import { useStored } from './useStored';

/** Extra quiet time after an autosave before auto-compiling. */
const AUTO_COMPILE_MS = 800;
/** Files the editing toolbar applies to. */
const TOOLBAR_FILES = /\.(tex|sty|cls|ltx)$/i;

export function Workspace({ projectId, theme }: { projectId: string; theme: Theme }) {
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [line, setLine] = useState<{ number: number; column?: number; length?: number } | null>(null);
  const [sidebar, setSidebar] = useState(false);
  /** Search across all files replaces the file list in the sidebar; `token` brings the cursor back to its box. */
  const [search, setSearch] = useState<{ query: string; token: number } | null>(null);
  const [cursor, setCursor] = useState<{ file: string; line: number } | null>(null);
  const [wordCountOpen, setWordCountOpen] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settings, setSettings] = useStored<Settings>('settings', {
    autoCompile: true,
    stopOnFirstError: false,
    timeLimitSec: 0,
    historyIdleMinutes: 20,
    toolbar: true,
  });
  /** Open history view; `file` narrows it to one file. */
  const [history, setHistory] = useState<{ file: string | null } | null>(null);
  /** Open export dialog; `snapshot` exports that version instead of the current files. */
  const [exporting, setExporting] = useState<{ snapshot?: { commit: string; when: string } } | null>(null);
  /** Spelling and grammar: bumped to check the open file again; findings of the open file. */
  const [spellVersion, setSpellVersion] = useState(0);
  const [spellOutcome, setSpellOutcome] = useState<SpellOutcome | null>(null);
  const [dictionaryOpen, setDictionaryOpen] = useState(false);
  const editor = useRef<EditorHandle>(null);
  const pdf = useRef<PdfHandle>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const autoTimer = useRef<number | undefined>(undefined);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [ask, dialog] = useDialog();
  const { state: compileState, fail, historyVersion } = useProjectEvents(projectId, settings.historyIdleMinutes || 20);
  const index = useProjectIndex(projectId);
  const outline = useOutline(projectId);
  const spellOn = project?.config.spellcheck === true;
  const { status: spellStatus, refresh: refreshSpell } = useSpellStatus(spellOn);
  const files = useMemo(() => flattenFiles(tree), [tree]);
  const mainDocument = project?.config.mainDocument ?? 'main.tex';
  const appearance = useMemo(
    () => normalizeAppearance({ theme: settings.editorTheme, fontSize: settings.fontSize, lineHeight: settings.lineHeight }),
    [settings.editorTheme, settings.fontSize, settings.lineHeight],
  );

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 5000);
  }, []);

  const compile = useCallback(async () => {
    clearTimeout(autoTimer.current);
    try {
      await editor.current?.flush();
      // That save re-armed auto-compile; this compile already covers it.
      clearTimeout(autoTimer.current);
      const { stopOnFirstError, timeLimitSec } = settingsRef.current;
      await api.compile(projectId, { stopOnFirstError, timeLimitSec });
    } catch (error) {
      fail((error as Error).message);
    }
  }, [projectId, fail]);

  const refreshTree = useCallback(async () => {
    const next = await api.tree(projectId);
    setTree(next);
    // Files came or went, so labels and citation keys may have too, and the headings.
    index.refresh();
    outline.refresh();
    return next;
  }, [projectId, index, outline.refresh]);

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    (async () => {
      let info = await api.project(projectId);
      const files = flattenFiles(await refreshTree());
      setSidebar(files.filter((f) => f.toLowerCase().endsWith('.tex')).length > 1);
      setActive(files.includes(info.config.mainDocument) ? info.config.mainDocument : (files[0] ?? null));
      setProject(info);

      if (info.config.trusted === null) {
        const trusted = await ask.confirm(
          `Do you trust "${projectId}"? Trusting it lets its documents and latexmkrc run programs on this computer.`,
          'Trust',
          "Don't trust",
        );
        info = { ...info, config: await api.configure(projectId, { trusted }) };
        setProject(info);
      }
      const status = await api.compileStatus(projectId);
      if (!status.hasPdf && status.status === 'idle' && files.includes(info.config.mainDocument)) await compile();
    })().catch((error) => setLoadError((error as Error).message));
  }, [projectId, ask, compile, refreshTree]);

  useEffect(() => () => {
    clearTimeout(autoTimer.current);
    clearTimeout(noticeTimer.current);
  }, []);

  /** Opens search across all files, starting from what is selected in the editor. */
  const openSearch = useCallback(() => {
    const selected = editor.current?.selectedText() ?? '';
    setSidebar(true);
    setSearch((current) => ({ query: selected || current?.query || '', token: (current?.token ?? 0) + 1 }));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        openSearch();
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === 's' || key === 'enter') void compile();
      else if (key === 'b') setSidebar((open) => !open);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [compile, openSearch]);

  // Shows the problem list when errors first appear.
  const hadErrors = useRef(false);
  useEffect(() => {
    if (compileState.status === 'running') return;
    const has = compileState.errors.length > 0;
    if (has && !hadErrors.current) setProblemsOpen(true);
    hadErrors.current = has;
  }, [compileState]);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      await ask.confirm((error as Error).message, 'OK', 'Close');
    }
    await refreshTree();
    setProject(await api.project(projectId));
  };

  const createEntry = async (type: 'file' | 'dir') => {
    const path = await ask.prompt(type === 'file' ? 'New file (for example chapters/intro.tex)' : 'New folder');
    if (!path) return;
    await run(async () => {
      await api.createEntry(projectId, path, type);
      if (type === 'file') setActive(path);
    });
  };

  const renameEntry = async (node: TreeNode) => {
    const to = await ask.prompt(`Rename or move "${node.path}" to`, node.path);
    if (!to || to === node.path) return;
    await run(async () => {
      await editor.current?.flush();
      await api.rename(projectId, node.path, to);
      editor.current?.forget(node.path);
      setActive((current) =>
        current === node.path || current?.startsWith(`${node.path}/`) ? to + current.slice(node.path.length) : current,
      );
    });
  };

  const deleteEntry = async (node: TreeNode) => {
    const what = node.type === 'dir' ? `the folder "${node.path}" and everything in it` : `"${node.path}"`;
    if (!(await ask.confirm(`Permanently delete ${what}?`, 'Delete'))) return;
    await run(async () => {
      // Dropped first so a pending autosave cannot bring the file back.
      editor.current?.forget(node.path);
      setActive((current) => (current === node.path || current?.startsWith(`${node.path}/`) ? null : current));
      await api.remove(projectId, node.path);
    });
  };

  const upload = (dir: string, files: File[]) =>
    run(async () => {
      for (const file of files) {
        try {
          await api.upload(projectId, dir, file, false);
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 409) throw error;
          if (!(await ask.confirm(`${error.message}. Replace it?`, 'Replace'))) continue;
          editor.current?.forget(dir ? `${dir}/${file.name}` : file.name);
          await api.upload(projectId, dir, file, true);
        }
      }
    });

  const configure = async (patch: Partial<ProjectConfig>) => {
    await run(() => api.configure(projectId, patch));
    if (patch.compiler || patch.mainDocument) void compile();
    if (patch.language) setSpellVersion((v) => v + 1);
  };

  const toggleSpell = async () => {
    const on = !spellOn;
    try {
      const config = await api.configure(projectId, { spellcheck: on });
      setProject((current) => current && { ...current, config });
      setSpellOutcome(null);
      // Off stops the Java process; on starts it now instead of with the first check.
      if (on) void api.spellStart().then(refreshSpell);
      else await api.spellStop();
    } catch (error) {
      showNotice((error as Error).message);
    }
    void refreshSpell();
  };

  const ignoreSpellRule = async (ruleId: string) => {
    try {
      const rules = [...new Set([...(project?.config.ignoredRules ?? []), ruleId])];
      const config = await api.configure(projectId, { ignoredRules: rules });
      setProject((current) => current && { ...current, config });
    } catch (error) {
      showNotice((error as Error).message);
    }
    setSpellVersion((v) => v + 1);
  };

  const addSpellWord = async (word: string, scope: 'project' | 'global') => {
    try {
      await api.addSpellWord(projectId, word, scope);
    } catch (error) {
      showNotice((error as Error).message);
    }
    setSpellVersion((v) => v + 1);
  };

  const spellIssues: SpellIssue[] = spellOutcome?.file === active ? spellOutcome.issues : [];
  const spellProblem =
    spellOutcome?.file === active && spellOutcome.status !== 'ok'
      ? (spellOutcome.message ?? spellStatus?.message ?? 'LanguageTool is not available.')
      : null;

  const restore = async <T,>(action: () => Promise<T>) => {
    clearTimeout(autoTimer.current);
    await editor.current?.flush();
    // So a pending autosave cannot undo the restore.
    editor.current?.forgetAll();
    try {
      return await action();
    } finally {
      const files = flattenFiles(await refreshTree());
      const info = await api.project(projectId);
      setProject(info);
      setActive((current) => (current && files.includes(current) ? current : info.config.mainDocument));
      editor.current?.reload();
      if (settingsRef.current.autoCompile) void compile();
    }
  };
  // (index.refresh is called by refreshTree above.)

  const jump = useCallback((file: string, number: number | null, found?: { column: number; length: number }) => {
    setActive(file);
    if (number) setLine({ number, ...found });
  }, []);

  const openMatch = (file: string, match: SearchMatch) => jump(file, match.line, { column: match.column, length: match.length });

  /** Editor to PDF: scrolls to the cursor's line and flashes it. */
  const syncToPdf = useCallback(async () => {
    const at = editor.current?.cursor();
    if (!at) return;
    try {
      await editor.current?.flush();
      // The history view covers the PDF.
      setHistory(null);
      const { page, rects } = await api.synctexView(projectId, at.file, at.line, at.column);
      pdf.current?.reveal(page, rects);
    } catch (error) {
      showNotice((error as Error).message);
    }
  }, [projectId, showNotice]);

  /** PDF to editor: a click opens the source line behind it. */
  const syncToSource = useCallback(
    async (page: number, x: number, y: number) => {
      try {
        const target = await api.synctexEdit(projectId, page, x, y);
        jump(target.file, target.line);
      } catch (error) {
        showNotice((error as Error).message);
      }
    },
    [projectId, jump, showNotice],
  );

  // Compile messages for the open file, shown in the editor's margin.
  const markers = useMemo<Marker[]>(() => {
    if (!active) return [];
    const here = (p: Problem) => p.file === active && p.line !== null;
    return [
      ...compileState.errors.filter(here).map((p) => ({ line: p.line!, severity: 'error' as const, message: p.message })),
      ...compileState.entries
        .filter((e) => e.severity !== 'error' && here(e))
        .map((e) => ({ line: e.line!, severity: e.severity, message: e.message })),
      ...compileState.warnings
        .filter(here)
        .map((p) => ({ line: p.line!, severity: 'warning' as const, message: `Overleaf: ${p.message}` })),
    ];
  }, [active, compileState.errors, compileState.entries, compileState.warnings]);

  if (loadError) {
    return (
      <div className="placeholder">
        {loadError} <a href="#/">Back to projects</a>
      </div>
    );
  }
  if (!project) return <div className="placeholder">Loading…</div>;

  return (
    <div className="workspace">
      <TopBar
        project={project}
        texFiles={flattenFiles(tree).filter((f) => f.toLowerCase().endsWith('.tex'))}
        compile={compileState}
        settings={settings}
        saveError={saveError}
        theme={theme}
        onSettings={setSettings}
        onConfigure={configure}
        onCompile={compile}
        onStop={() => void api.stopCompile(projectId)}
        onToggleSidebar={() => setSidebar((open) => !open)}
        historyOpen={history !== null}
        onToggleHistory={() => setHistory((open) => (open ? null : { file: null }))}
        onExport={() => setExporting({})}
        onWordCount={() => setWordCountOpen(true)}
        spellStatus={spellStatus}
        onSpellChanged={() => setSpellVersion((v) => v + 1)}
        onToggleSpell={() => void toggleSpell()}
        onEditDictionary={() => setDictionaryOpen(true)}
      />
      {!project.texAvailable && <div className="banner">latexmk was not found. Install TeX Live and restart the server.</div>}
      {spellOn && spellStatus?.state === 'error' && (
        <div className="banner" role="status">Spelling and grammar check: {spellStatus.message}</div>
      )}
      {notice && <div className="banner" role="status">{notice}</div>}
      <div className="workspace-body">
        {sidebar && search && (
          <SearchPanel
            projectId={projectId}
            initialQuery={search.query}
            focusToken={search.token}
            flush={async () => editor.current?.flush()}
            rewrite={restore}
            ask={ask}
            onOpen={openMatch}
            onClose={() => setSearch(null)}
          />
        )}
        {sidebar && !search && (
          <Sidebar
            tree={tree}
            active={active}
            mainDocument={project.config.mainDocument}
            onOpen={setActive}
            onNew={createEntry}
            onRename={renameEntry}
            onDelete={deleteEntry}
            onUpload={upload}
            onHistory={(node) => setHistory({ file: node.path })}
            onSearch={openSearch}
            outline={outline.entries}
            cursor={cursor}
            onOutlineOpen={(entry) => jump(entry.file, entry.line)}
          />
        )}
        <Group orientation="horizontal" className="panes">
          <Panel id="editor" defaultSize="50%" minSize="20%">
            <div className="editor-column">
              {settings.toolbar !== false && active && TOOLBAR_FILES.test(active) && (
                <EditorToolbar
                  projectId={projectId}
                  editor={editor}
                  files={files}
                  mainDocument={mainDocument}
                  onSyncToPdf={syncToPdf}
                  onUpload={(chosen) => void upload('', chosen)}
                  spell={{ enabled: spellOn, status: spellStatus, onToggle: () => void toggleSpell() }}
                />
              )}
              <CodeEditor
                ref={editor}
                projectId={projectId}
                path={active}
                line={line}
                appearance={appearance}
                onCursor={setCursor}
                markers={markers}
                completionData={() => ({ index: index.get(), files, mainDocument })}
                onSyncToPdf={syncToPdf}
                onEdit={() => clearTimeout(autoTimer.current)}
                onSaved={() => {
                  index.refresh();
                  outline.refresh();
                  clearTimeout(autoTimer.current);
                  if (settingsRef.current.autoCompile) autoTimer.current = window.setTimeout(compile, AUTO_COMPILE_MS);
                }}
                onSaveError={setSaveError}
                spellEnabled={spellOn}
                spellVersion={spellVersion}
                onSpellOutcome={setSpellOutcome}
                onSpellIgnoreRule={(rule) => void ignoreSpellRule(rule)}
                onSpellAddWord={(word, scope) => void addSpellWord(word, scope)}
              />
              <ProblemsPanel
                projectId={projectId}
                errors={compileState.errors}
                entries={compileState.entries}
                warnings={compileState.warnings}
                open={problemsOpen}
                onToggle={() => setProblemsOpen((open) => !open)}
                onJump={jump}
                spell={
                  spellOn
                    ? { issues: spellIssues, problem: spellProblem, onJump: (issue) => editor.current?.select(issue.from, issue.to) }
                    : undefined
                }
              />
            </div>
          </Panel>
          <Separator className="divider" />
          <Panel id="pdf" minSize="20%">
            {/* History covers the PDF, which stays mounted to keep its place. */}
            <div className="pdf-area">
              <PdfPane ref={pdf} projectId={projectId} version={compileState.pdfVersion} onSyncClick={syncToSource} />
              {history && (
                <HistoryPanel
                  projectId={projectId}
                  file={history.file}
                  version={historyVersion}
                  ask={ask}
                  flush={async () => editor.current?.flush()}
                  onRestore={restore}
                  onShowAll={() => setHistory({ file: null })}
                  onExport={(commit, when) => setExporting({ snapshot: { commit, when } })}
                  onClose={() => setHistory(null)}
                />
              )}
            </div>
          </Panel>
        </Group>
      </div>
      {exporting && (
        <ExportDialog
          projectId={projectId}
          config={project.config}
          snapshot={exporting.snapshot}
          flush={async () => editor.current?.flush()}
          onClose={() => setExporting(null)}
        />
      )}
      {wordCountOpen && (
        <WordCountDialog
          projectId={projectId}
          mainDocument={mainDocument}
          flush={async () => editor.current?.flush()}
          onClose={() => setWordCountOpen(false)}
        />
      )}
      {dictionaryOpen && (
        <DictionaryDialog
          projectId={projectId}
          onClose={(changed) => {
            setDictionaryOpen(false);
            if (changed) setSpellVersion((v) => v + 1);
          }}
        />
      )}
      {dialog}
    </div>
  );
}
