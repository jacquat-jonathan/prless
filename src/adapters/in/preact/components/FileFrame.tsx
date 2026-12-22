import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { FileDiff } from '../../../../domain/types';
import { startsOpen, type Placement } from '../../../../application/placement';
import { useReview } from '../review-context';
import { CommentBox } from './CommentBox';
import { CommentThread } from './CommentThread';
import { LazyBody } from './LazyBody';
import type { ViewedProps } from './DiffView';
import { Icon } from './Icon';
import { ImageDiff, isImageFile } from './ImageDiff';

export const RANGE_HINT = 'Shift-click another + or line number on the same side to extend the range.';

export function fileLabel(f: FileDiff): string {
  if (f.status === 'renamed') return `renamed from ${f.oldPath}`;
  return f.status === 'modified' ? '' : f.status;
}

type Block = 'add' | 'del' | 'none';

/** Five blocks shared between added and removed lines in proportion; fewer than five changed lines use
 *  one block each. Any added or removed line keeps at least one block. */
export function changeBlocks(added: number, removed: number): Block[] {
  const total = added + removed;
  const used = Math.min(5, total);
  let add = total ? Math.round((used * added) / total) : 0;
  if (added > 0) add = Math.max(1, add);
  if (removed > 0) add = Math.min(add, used - 1);
  return Array.from({ length: 5 }, (_, i): Block => (i < add ? 'add' : i < used ? 'del' : 'none'));
}

function ChangeBar({ added, removed }: { added: number; removed: number }) {
  return (
    <span class="change-bar" title={`${added} added, ${removed} removed`}>
      {changeBlocks(added, removed).map((b, i) => <span key={i} class={`block-${b}`} />)}
    </span>
  );
}

/** The header, file-level comments, collapse button and lazy body shared by the Unified and Split views. */
export function FileFrame(props: { file: FileDiff; index: number; placement: Placement; viewedState?: ViewedProps; whitespaceOnly?: boolean; children: ComponentChildren }) {
  const { file, index, placement, viewedState } = props;
  const ctx = useReview();
  const viewed = !!viewedState && viewedState.viewed[file.path] === file.hash;
  const collapse = !!viewedState?.collapseViewed;
  const [open, setOpen] = useState(() => startsOpen(file, placement) && !(collapse && viewed));
  const sectionRef = useRef<HTMLElement>(null);
  const wasViewedRef = useRef(viewed);
  useEffect(() => {
    if (wasViewedRef.current === viewed) return;
    wasViewedRef.current = viewed;
    if (!collapse) return;
    // Ticking collapses the file and unticking (or the file changing since) opens it again.
    setOpen(!viewed);
    // If the reviewer was inside the file, its sticky header was showing at the top: keep the
    // collapsed header there so the next file follows on, instead of jumping further down the page.
    const el = sectionRef.current;
    const topbar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 0;
    if (viewed && el && el.getBoundingClientRect().top < topbar) el.scrollIntoView?.({ block: 'start' });
  }, [viewed, collapse]);
  const draftKey = `file:${file.path}`;
  const composing = ctx.textDrafts[draftKey];
  const label = fileLabel(file);
  // Where the first change is, for the editor; a deleted file has nothing to open.
  const firstLine = file.hunks[0]?.lines.find((line) => line.kind !== 'context' && line.newNo !== undefined)?.newNo ?? file.hunks[0]?.lines[0]?.newNo ?? 1;
  const editor = file.status === 'deleted' ? null : ctx.editorLink?.(file.path, firstLine);
  const cut = file.path.lastIndexOf('/');
  return (
    <section class={`file${viewed ? ' viewed' : ''}`} id={`file-${index}`} ref={sectionRef}>
      <header class="file-head">
        {file.hunks.length > 0 ? (
          <button class="icon-button toggle-diff" aria-label={open ? 'Hide diff' : 'Show diff'} aria-expanded={open} title={`${open ? 'Hide' : 'Show'} diff (o)`} onClick={() => setOpen(!open)}>
            <Icon name="chevron" />
          </button>
        ) : (
          <span class="toggle-space" />
        )}
        <span class="path" title={file.path}>
          {cut > 0 && <span class="dir">{file.path.slice(0, cut + 1)}</span>}
          <span class="name">{file.path.slice(cut + 1)}</span>
        </span>
        {label && <span class="badge">{label}</span>}
        <span class="spacer" />
        <span class="plus">+{file.added}</span>
        <span class="minus">−{file.removed}</span>
        <ChangeBar added={file.added} removed={file.removed} />
        {editor && (
          <a class="icon-link" href={editor} aria-label={`Open ${file.path} in your editor`} title="Open in your editor">
            <Icon name="editor" />
          </a>
        )}
        {!ctx.readOnly && (
          <button class="icon-button" aria-label="Comment on whole file" title="Comment on whole file" onClick={() => ctx.openTextDraft(draftKey)}>
            <Icon name="comment" />
          </button>
        )}
        {ctx.openInFull && (
          <button class="quiet" aria-label={`Open ${file.path} in all changes`} title="Show this file in all changes, where it can be commented on" onClick={() => ctx.openInFull!(file.path)}>
            Open in all changes
          </button>
        )}
        {viewedState && (
          <label class="viewed-toggle">
            <input type="checkbox" checked={viewed} onChange={(e) => viewedState.onViewed(file, (e.target as HTMLInputElement).checked)} />
            Viewed
          </label>
        )}
      </header>
      {composing && (
        <div class="row-extra pad">
          <CommentBox
            initial={composing.text}
            onTextChange={(text) => ctx.setTextDraft(draftKey, text)}
            onCancel={() => ctx.cancelTextDraft(draftKey)}
            onSubmit={async (t, label) => {
              await (label ? ctx.addFileComment(file.path, t, label) : ctx.addFileComment(file.path, t));
            }}
          />
        </div>
      )}
      {placement.fileComments.length > 0 && (
        <div class="row-extra pad">
          <CommentThread comments={placement.fileComments} />
        </div>
      )}
      {ctx.loadImage && isImageFile(file) ? <LazyBody><ImageDiff file={file} load={ctx.loadImage} /></LazyBody> : file.status === 'binary' && <div class="binary-note">Binary file, not shown.</div>}
      {props.whitespaceOnly && <div class="binary-note">Only whitespace changed; hidden by your settings.</div>}
      {open && file.hunks.length > 0 && <LazyBody>{props.children}</LazyBody>}
      {placement.orphans.length > 0 && (
        <div class="row-extra pad">
          <h4 class="orphan-title">Comments that no longer match the code</h4>
          <CommentThread comments={placement.orphans} />
        </div>
      )}
    </section>
  );
}
