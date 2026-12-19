import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Comment, FileDiff } from '../../../../domain/types';
import { currentFileSection, fileIndex } from '../navigation';
import { buildFileTree, collectFolderPaths, type FolderNode, type TreeItem, type TreeNode } from '../fileTree';
import { clampSidebarWidth, DEFAULT_SETTINGS, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, type FileListMode } from '../settings';
import { Icon } from './Icon';

function countFor(path: string, comments: Comment[]): number {
  return comments.filter((c) => (c.scope === 'file' ? c.path === path : c.scope === 'line' && c.anchor?.path === path)).length;
}

/** Every space-separated word of the filter appears in the path, ignoring case. */
export function matchesFilter(path: string, filter: string): boolean {
  const lower = path.toLowerCase();
  return filter.toLowerCase().split(/\s+/).every((word) => lower.includes(word));
}

const STATUS: Record<FileDiff['status'], string> = { added: 'A', deleted: 'D', modified: 'M', renamed: 'R', binary: 'B' };

function statusTitle(f: FileDiff): string {
  if (f.status === 'renamed') return `Renamed from ${f.oldPath}`;
  return f.status[0].toUpperCase() + f.status.slice(1);
}

type Item = { f: FileDiff; i: number };

/** Files by folder, the folders in the order their first file appears. Files at the root have the folder ''. */
export function groupByFolder<T extends Item>(items: T[]): { folder: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const folder = item.f.path.slice(0, Math.max(0, item.f.path.lastIndexOf('/')));
    groups.set(folder, [...(groups.get(folder) ?? []), item]);
  }
  return [...groups].map(([folder, list]) => ({ folder, items: list }));
}

/** The index of the file the reviewer is reading, followed as the page scrolls (once per frame). */
function useCurrentFile(files: FileDiff[]): number | null {
  const [current, setCurrent] = useState<number | null>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const section = currentFileSection();
      setCurrent(section ? fileIndex(section) : null);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [files]);
  return current;
}

function hasUnresolved(node: TreeNode, unresolvedPaths: Set<string>): boolean {
  if (node.kind === 'file') return unresolvedPaths.has(node.item.f.path);
  return node.children.some((child) => hasUnresolved(child, unresolvedPaths));
}

function FileRow(props: {
  item: TreeItem;
  commentCount: number;
  allResolved?: boolean;
  isCurrent: boolean;
  locked?: boolean;
  onViewed?: (file: FileDiff, viewed: boolean) => void;
}) {
  const { item: { f, i, isViewed }, commentCount, allResolved, isCurrent, locked, onViewed } = props;
  return (
    <div class={`file-item${isViewed ? ' viewed' : ''}${isCurrent ? ' current' : ''}`}>
      {onViewed && (
        <input
          type="checkbox"
          checked={isViewed}
          disabled={locked}
          title="Mark as viewed"
          onChange={(e) => onViewed(f, (e.target as HTMLInputElement).checked)}
        />
      )}
      <a href={`#file-${i}`} aria-current={isCurrent ? 'location' : undefined}>
        <span class={`status status-${f.status}`} title={statusTitle(f)}>{STATUS[f.status]}</span>
        <span class="name">{f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
        <span class="counts">
          <span class="plus">+{f.added}</span> <span class="minus">−{f.removed}</span>
        </span>
        {commentCount > 0 && (
          <span class={`comment-count${allResolved ? ' resolved' : ''}`} title={`${commentCount} ${allResolved ? 'resolved ' : ''}comment${commentCount === 1 ? '' : 's'}`}>
            <Icon name="comment" size={12} />{commentCount}
          </span>
        )}
      </a>
    </div>
  );
}

function TreeNodes(props: {
  nodes: TreeNode[];
  unresolvedPaths: Set<string>;
  collapsed: Set<string>;
  forceExpanded: boolean;
  onToggleFolder: (folder: FolderNode, recursive: boolean) => void;
  current: number | null;
  locked?: boolean;
  onViewed?: (file: FileDiff, viewed: boolean) => void;
}) {
  const { nodes, unresolvedPaths, collapsed, forceExpanded, onToggleFolder, current, locked, onViewed } = props;
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === 'file') {
          return (
            <FileRow
              key={node.item.f.path}
              item={node.item}
              commentCount={node.commentCount}
              allResolved={node.commentCount > 0 && !unresolvedPaths.has(node.item.f.path)}
              isCurrent={current === node.item.i}
              locked={locked}
              onViewed={onViewed}
            />
          );
        }
        const isCollapsed = !forceExpanded && collapsed.has(node.path);
        const folderResolved = node.commentCount > 0 && !hasUnresolved(node, unresolvedPaths);
        return (
          <div key={node.path} class="file-tree-branch">
            <button
              type="button"
              class={`file-tree-folder${isCollapsed ? ' collapsed' : ''}`}
              aria-expanded={!isCollapsed}
              title={`${node.path} (Alt-click to toggle all nested folders)`}
              onClick={(e) => onToggleFolder(node, e.altKey)}
            >
              <Icon name="chevron" size={12} />
              <Icon name="folder" size={14} />
              <span class="file-tree-folder-name">{node.name}</span>
              <span class="file-tree-folder-meta">
                {node.viewedCount}/{node.fileCount}
              </span>
              {node.commentCount > 0 && (
                <span class={`comment-count${folderResolved ? ' resolved' : ''}`} title={`${node.commentCount} ${folderResolved ? 'resolved ' : ''}comment${node.commentCount === 1 ? '' : 's'}`}>
                  <Icon name="comment" size={11} />{node.commentCount}
                </span>
              )}
            </button>
            {!isCollapsed && (
              <div class="file-tree-children">
                <TreeNodes
                  nodes={node.children}
                  unresolvedPaths={unresolvedPaths}
                  collapsed={collapsed}
                  forceExpanded={forceExpanded}
                  onToggleFolder={onToggleFolder}
                  current={current}
                  locked={locked}
                  onViewed={onViewed}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export function FileList(props: {
  files: FileDiff[];
  comments: Comment[];
  viewed: Record<string, string>;
  /** Absent where files cannot be marked as viewed (a round's changes): no boxes and no progress. */
  onViewed?: (file: FileDiff, viewed: boolean) => void;
  hideViewed?: boolean;
  onHideViewed?: (hide: boolean) => void;
  showResolved?: boolean;
  onShowResolved?: (show: boolean) => void;
  mode?: FileListMode;
  onModeChange?: (mode: FileListMode) => void;
  sidebarWidth?: number;
  onSidebarWidth?: (width: number) => void;
  /** A closed review: files can no longer be marked as viewed. */
  locked?: boolean;
}) {
  const { files, comments, viewed, hideViewed = false, mode = DEFAULT_SETTINGS.fileListMode, sidebarWidth = SIDEBAR_DEFAULT } = props;
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  // The width being dragged: shown live through the CSS variable, saved once on release.
  const dragWidthRef = useRef<number | null>(null);
  const current = useCurrentFile(files);
  const done = files.filter((f) => viewed[f.path] === f.hash).length;
  const trimmedFilter = filter.trim();

  // Keep each file's index in the whole list: the links point at the diff's #file-<index>.
  const shown = useMemo(
    () =>
      files
        .map((f, i) => ({ f, i, isViewed: viewed[f.path] === f.hash }))
        .filter(({ f, isViewed }) => !(hideViewed && isViewed) && matchesFilter(f.path, trimmedFilter)),
    [files, viewed, hideViewed, trimmedFilter],
  );

  const commentCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const { f } of shown) map[f.path] = countFor(f.path, comments);
    return map;
  }, [shown, comments]);

  const unresolvedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const c of comments) {
      if (c.status === 'resolved') continue;
      const p = c.scope === 'file' ? c.path : c.scope === 'line' ? c.anchor?.path : undefined;
      if (p) set.add(p);
    }
    return set;
  }, [comments]);

  const tree = useMemo(() => (mode === 'tree' ? buildFileTree(shown, commentCounts) : []), [mode, shown, commentCounts]);

  const toggleFolder = (folder: FolderNode, recursive: boolean) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      const shouldCollapse = !prev.has(folder.path);
      const targets = recursive ? [folder.path, ...collectFolderPaths(folder.children)] : [folder.path];
      for (const path of targets) {
        if (shouldCollapse) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  };

  const clampToViewport = (w: number) => clampSidebarWidth(w, window.innerWidth);
  const applyWidth = (w: number) => props.onSidebarWidth?.(clampToViewport(w));

  return (
    <nav class="sidebar">
      <div class="sidebar-scroll">
        <div class="sidebar-head">
          <h3>{files.length} changed file{files.length === 1 ? '' : 's'}</h3>
          {props.onModeChange && (
            <div class="seg sidebar-mode" role="group" aria-label="File list view">
              <button type="button" class={mode === 'tree' ? 'on' : ''} onClick={() => props.onModeChange!('tree')}>Tree</button>
              <button type="button" class={mode === 'flat' ? 'on' : ''} onClick={() => props.onModeChange!('flat')}>List</button>
            </div>
          )}
        </div>
        {props.onViewed && <div class="progress-row">
          <div class="progress" role="progressbar" aria-label="Viewed files" aria-valuemin={0} aria-valuemax={files.length} aria-valuenow={done}>
            <div class="progress-fill" style={{ width: `${files.length ? Math.round((done / files.length) * 100) : 0}%` }} />
          </div>
          <span class="progress-text">{done} of {files.length} viewed</span>
        </div>}
        <div class="file-filter">
          <input
            type="search"
            placeholder="Filter files…"
            aria-label="Filter files"
            value={filter}
            onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setFilter('');
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
          {props.onHideViewed && (
            <label class="check">
              <input type="checkbox" checked={hideViewed} onChange={(e) => props.onHideViewed!((e.target as HTMLInputElement).checked)} />
              Hide viewed
            </label>
          )}
          {props.onShowResolved && (
            <label class="check">
              <input type="checkbox" checked={!!props.showResolved} onChange={(e) => props.onShowResolved!((e.target as HTMLInputElement).checked)} />
              Show resolved
            </label>
          )}
        </div>
        {shown.length === 0 && files.length > 0 && (
          <div class="file-filter-empty">{trimmedFilter ? 'No files match.' : 'All files viewed.'}</div>
        )}
        {mode === 'tree' ? (
          <div class="file-tree">
            <TreeNodes
              nodes={tree}
              unresolvedPaths={unresolvedPaths}
              collapsed={collapsed}
              forceExpanded={trimmedFilter.length > 0}
              onToggleFolder={toggleFolder}
              current={current}
              locked={props.locked}
              onViewed={props.onViewed}
            />
          </div>
        ) : (
          groupByFolder(shown).map(({ folder, items }) => (
            <div key={folder} class="file-folder">
              {folder && <div class="file-group" title={folder}><Icon name="folder" size={14} />{folder}</div>}
              {items.map((item) => (
                <FileRow
                  key={item.f.path}
                  item={item}
                  commentCount={commentCounts[item.f.path] ?? 0}
                  allResolved={(commentCounts[item.f.path] ?? 0) > 0 && !unresolvedPaths.has(item.f.path)}
                  isCurrent={current === item.i}
                  locked={props.locked}
                  onViewed={props.onViewed}
                />
              ))}
            </div>
          ))
        )}
      </div>
      {props.onSidebarWidth && (
        <div
          class="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={SIDEBAR_MAX}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          title="Drag to resize sidebar (double-click to reset)"
          onDblClick={() => applyWidth(SIDEBAR_DEFAULT)}
          onPointerDown={(e) => {
            dragWidthRef.current = sidebarWidth;
            (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (dragWidthRef.current === null) return;
            dragWidthRef.current = clampToViewport(e.clientX);
            document.documentElement.style.setProperty('--sidebar-w', `${dragWidthRef.current}px`);
          }}
          onPointerUp={(e) => {
            const width = dragWidthRef.current;
            dragWidthRef.current = null;
            (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
            if (width !== null && width !== sidebarWidth) applyWidth(width);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); applyWidth(sidebarWidth - 16); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); applyWidth(sidebarWidth + 16); }
            else if (e.key === 'Home') { e.preventDefault(); applyWidth(SIDEBAR_DEFAULT); }
          }}
        />
      )}
    </nav>
  );
}
