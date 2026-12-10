import { useEffect, useMemo, useRef, useState } from 'react';
import type { OutlineEntry, TreeNode } from '../api';
import { useStored } from '../useStored';

interface Props {
  tree: TreeNode[];
  active: string | null;
  mainDocument: string;
  onOpen(path: string): void;
  onNew(type: 'file' | 'dir'): void;
  onRename(node: TreeNode): void;
  onDelete(node: TreeNode): void;
  onUpload(dir: string, files: File[]): void;
  onHistory(node: TreeNode): void;
  onSearch(): void;
  /** Headings of the whole project, in reading order. */
  outline: OutlineEntry[];
  /** Where the editor's cursor is. */
  cursor: { file: string; line: number } | null;
  onOutlineOpen(entry: OutlineEntry): void;
}

/** The heading the cursor is under: the last one at or above it in the open file. */
function currentHeading(outline: OutlineEntry[], cursor: Props['cursor']): number {
  if (!cursor) return -1;
  let found = -1;
  outline.forEach((entry, index) => {
    if (entry.file === cursor.file && entry.line <= cursor.line) found = index;
  });
  return found;
}

export function Sidebar(props: Props) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  const target = useRef('');
  const [menu, setMenu] = useState<{ node: TreeNode; x: number; y: number } | null>(null);
  const [outlineOpen, setOutlineOpen] = useStored('outlineOpen', true);
  const here = useMemo(() => currentHeading(props.outline, props.cursor), [props.outline, props.cursor]);
  // The shallowest heading level is not indented, so a document without chapters starts at the edge.
  const topLevel = Math.min(4, ...props.outline.map((entry) => entry.level));
  const currentRow = useRef<HTMLLIElement>(null);

  // Keeps the current heading in view as the cursor moves through the document.
  useEffect(() => {
    currentRow.current?.scrollIntoView({ block: 'nearest' });
  }, [here]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      if (event.target instanceof Element && event.target.closest('.context-menu')) return;
      setMenu(null);
    };
    const events = ['pointerdown', 'keydown', 'blur', 'resize'];
    for (const name of events) window.addEventListener(name, close);
    return () => {
      for (const name of events) window.removeEventListener(name, close);
    };
  }, [menu]);

  const choose = (action: (node: TreeNode) => void) => {
    action(menu!.node);
    setMenu(null);
  };

  const upload = (dir: string) => {
    target.current = dir;
    input.current!.click();
  };

  const toggle = (path: string) =>
    setClosed((previous) => {
      const next = new Set(previous);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const render = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => (
      <li key={node.path}>
        <div
          className={`tree-row ${props.active === node.path ? 'active' : ''}`}
          style={{ paddingLeft: depth * 12 + 6 }}
          onContextMenu={(event) => {
            if (node.type === 'dir') return;
            event.preventDefault();
            setMenu({ node, x: event.clientX, y: event.clientY });
          }}
        >
          <button
            className="tree-name"
            title={node.path}
            onClick={() => (node.type === 'dir' ? toggle(node.path) : props.onOpen(node.path))}
          >
            <span className="tree-icon">{node.type === 'dir' ? (closed.has(node.path) ? '▸' : '▾') : ''}</span>
            {node.name}
            {node.path === props.mainDocument && <span className="main-mark">main</span>}
          </button>
          <span className="tree-actions">
            {node.type === 'dir' && <button title="Upload into folder" onClick={() => upload(node.path)}>↑</button>}
            <button title="Rename or move" onClick={() => props.onRename(node)}>✎</button>
            <button title="Delete" onClick={() => props.onDelete(node)}>✕</button>
          </span>
        </div>
        {node.type === 'dir' && !closed.has(node.path) && <ul>{render(node.children ?? [], depth + 1)}</ul>}
      </li>
    ));

  return (
    <nav className="sidebar" aria-label="Files">
      <div className="sidebar-actions">
        <button onClick={() => props.onNew('file')}>+ File</button>
        <button onClick={() => props.onNew('dir')}>+ Folder</button>
        <button onClick={() => upload('')}>Upload</button>
        <button onClick={props.onSearch} title="Search in all files (Ctrl+Shift+F)">Search</button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            props.onUpload(target.current, [...(event.target.files ?? [])]);
            event.target.value = '';
          }}
        />
      </div>
      <ul className="sidebar-tree">{render(props.tree, 0)}</ul>
      <section className="outline" aria-label="File outline">
        <button className="outline-head" aria-expanded={outlineOpen} onClick={() => setOutlineOpen(!outlineOpen)}>
          <span className="tree-icon">{outlineOpen ? '▾' : '▸'}</span>File outline
        </button>
        {outlineOpen && (
          props.outline.length === 0 ? (
            <p className="muted outline-empty">No sections yet.</p>
          ) : (
            <ul>
              {props.outline.map((entry, index) => (
                <li key={`${entry.file}:${entry.line}:${index}`} ref={index === here ? currentRow : undefined}>
                  <button
                    className={`outline-entry ${index === here ? 'current' : ''}`}
                    style={{ paddingLeft: 8 + (entry.level - topLevel) * 12 }}
                    title={`${entry.file}, line ${entry.line}`}
                    aria-current={index === here ? 'location' : undefined}
                    onClick={() => props.onOutlineOpen(entry)}
                  >
                    {entry.title}
                  </button>
                </li>
              ))}
            </ul>
          )
        )}
      </section>
      {menu && (
        <div className="context-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
          <button role="menuitem" autoFocus onClick={() => choose(props.onHistory)}>History of this file</button>
          <button role="menuitem" onClick={() => choose(props.onRename)}>Rename or move</button>
          <button role="menuitem" onClick={() => choose(props.onDelete)}>Delete</button>
        </div>
      )}
    </nav>
  );
}
