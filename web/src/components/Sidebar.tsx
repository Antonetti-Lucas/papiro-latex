import { useRef, useState } from 'react';
import type { TreeNode } from '../api';

interface Props {
  tree: TreeNode[];
  active: string | null;
  mainDocument: string;
  onOpen(path: string): void;
  onNew(type: 'file' | 'dir'): void;
  onRename(node: TreeNode): void;
  onDelete(node: TreeNode): void;
  onUpload(dir: string, files: File[]): void;
}

export function Sidebar(props: Props) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  const target = useRef('');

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
        <div className={`tree-row ${props.active === node.path ? 'active' : ''}`} style={{ paddingLeft: depth * 12 + 6 }}>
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
      <ul>{render(props.tree, 0)}</ul>
    </nav>
  );
}
