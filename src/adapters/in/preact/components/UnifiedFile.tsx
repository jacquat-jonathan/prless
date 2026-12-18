import { Fragment } from 'preact';
import type { FileDiff, Line } from '../../../../domain/types';
import { highlightLine } from '../highlight';
import { inlineHunkRows } from '../wordDiff';
import { describeDraft, inDraftRange } from '../../../../application/draft';
import { lineKey, placeComments, type Placement } from '../../../../application/placement';
import { useReview } from '../review-context';
import { CommentBox } from './CommentBox';
import { CommentThread } from './CommentThread';
import { FileFrame, RANGE_HINT } from './FileFrame';
import { LineAction } from './LineAction';
import { useHiddenLines } from './HiddenLines';
import type { ViewedProps } from './DiffView';

const SIGN = { add: '+', del: '−', context: '' } as const;

/** Lines that were hidden between hunks: shown like context, but not commentable (they are not in the diff). */
function hiddenRows(path: string) {
  return (lines: Line[]) =>
    lines.map((l) => (
      <div key={l.newNo} class="row context revealed">
        <span class="no">{l.oldNo}</span>
        <span class="no">{l.newNo}</span>
        <span class="sign" />
        <code class="code" dangerouslySetInnerHTML={{ __html: highlightLine(path, l.text.replace(/\r$/, '')) || ' ' }} />
      </div>
    ));
}

function DiffTable({ file, placement }: { file: FileDiff; placement: Placement }) {
  const ctx = useReview();
  const d = ctx.draft;
  const hidden = useHiddenLines(file);
  const rows = hiddenRows(file.path);
  return (
    <div class="diff">
      {file.hunks.map((h, i) => {
        const items = inlineHunkRows(h);
        return (
        <div key={i}>
          {hidden(i, rows)}
          <div class="hunk-head">{h.header}</div>
          {items.map((item, j) => {
            const oldNo = item.kind === 'mod' ? item.del.oldNo : item.line.oldNo;
            const newNo = item.kind === 'mod' ? item.add.newNo : item.line.newNo;
            const threads = [
              ...(oldNo !== undefined ? placement.byLine[lineKey('old', oldNo)] ?? [] : []),
              ...(newNo !== undefined ? placement.byLine[lineKey('new', newNo)] ?? [] : []),
            ];
            const draftHere = !!d && d.path === file.path && (d.side === 'old' ? oldNo === d.end : newNo === d.end);
            const selected =
              (newNo !== undefined && inDraftRange(d, file.path, 'new', newNo)) ||
              (oldNo !== undefined && inDraftRange(d, file.path, 'old', oldNo));
            return (
              <Fragment key={j}>
                <div class={`row ${item.kind === 'mod' ? 'mod' : item.line.kind}${selected ? ' selected' : ''}`}>
                  {newNo !== undefined ? (
                    <LineAction file={file} side="new" no={newNo} />
                  ) : (
                    oldNo !== undefined && <LineAction file={file} side="old" no={oldNo} />
                  )}
                  <span class={`no${oldNo !== undefined ? ' clickable' : ''}`} title="Comment on this line (shift-click to extend)"
                    onClick={(e) => oldNo !== undefined && ctx.beginDraft(file, 'old', oldNo, e.shiftKey)}>{oldNo ?? ''}</span>
                  <span class={`no${newNo !== undefined ? ' clickable' : ''}`} title="Comment on this line (shift-click to extend)"
                    onClick={(e) => newNo !== undefined && ctx.beginDraft(file, 'new', newNo, e.shiftKey)}>{newNo ?? ''}</span>
                  <span class="sign">{item.kind === 'mod' ? '~' : SIGN[item.line.kind]}</span>
                  {item.kind === 'mod' ? (
                    <code class="code">
                      {item.segments.map((seg, s) =>
                        seg.kind === 'del' ? <mark key={s} class="wd-del">{seg.text}</mark>
                          : seg.kind === 'add' ? <mark key={s} class="wd-add">{seg.text}</mark>
                            : seg.text,
                      )}
                    </code>
                  ) : (
                    <code class="code" dangerouslySetInnerHTML={{ __html: highlightLine(file.path, item.line.text.replace(/\r$/, '')) || ' ' }} />
                  )}
                </div>
                {threads.length > 0 && <div class="row-extra"><CommentThread comments={threads} /></div>}
                {draftHere && (
                  <div class="row-extra">
                    <CommentBox heading={describeDraft(d!)} hint={RANGE_HINT} notice={d?.notice} initial={d?.text} onTextChange={ctx.setDraftText} onCancel={ctx.cancelDraft} onSubmit={(t) => ctx.submitDraft(t)} />
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
        );
      })}
      {hidden(file.hunks.length, rows)}
    </div>
  );
}

export function UnifiedFile({ file, index, viewedState }: { file: FileDiff; index: number; viewedState?: ViewedProps }) {
  const ctx = useReview();
  const placement = placeComments(file, ctx.comments);
  return (
    <FileFrame file={file} index={index} placement={placement} viewedState={viewedState}>
      <DiffTable file={file} placement={placement} />
    </FileFrame>
  );
}
