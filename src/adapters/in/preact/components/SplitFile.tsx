import { Fragment } from 'preact';
import type { FileDiff, Line } from '../../../../domain/types';
import { highlightHunk, highlightLine } from '../highlight';
import { AgentNotes } from './AgentNotes';
import { markRanges, wordHighlights, type Range } from '../wordDiff';
import { pairLines } from '../pairLines';
import { describeDraft, inDraftRange } from '../../../../application/draft';
import { lineKey, placeComments, type Placement, type Side } from '../../../../application/placement';
import { useReview } from '../review-context';
import { CommentBox } from './CommentBox';
import { CommentThread } from './CommentThread';
import { FileFrame, RANGE_HINT } from './FileFrame';
import { LineAction, LineNumber } from './LineAction';
import { useHiddenLines } from './HiddenLines';
import type { ViewedProps } from './DiffView';

function Half({ file, line, side, words, code }: { file: FileDiff; line?: Line; side: Side; words: Map<Line, Range[]>; code: Map<Line, string> }) {
  const ctx = useReview();
  if (!line) return <div class="half empty-half" />;
  const no = side === 'old' ? line.oldNo : line.newNo;
  return (
    <div class={`half ${line.kind}${no !== undefined && inDraftRange(ctx.draft, file.path, side, no) ? ' selected' : ''}`}>
      {no !== undefined && <LineAction file={file} side={side} no={no} />}
      <LineNumber file={file} side={side} no={no} />
      <span class="sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</span>
      <code class="code" dangerouslySetInnerHTML={{ __html: markRanges(code.get(line) ?? '', words.get(line) ?? []) || ' ' }} />
    </div>
  );
}

/** Lines that were hidden between hunks: shown like context on both sides, but not commentable. */
function hiddenRows(path: string) {
  const half = (no: number | undefined, text: string) => (
    <div class="half context">
      <span class="no">{no}</span>
      <span class="sign" />
      <code class="code" dangerouslySetInnerHTML={{ __html: highlightLine(path, text.replace(/\r$/, '')) || ' ' }} />
    </div>
  );
  return (lines: Line[]) =>
    lines.map((l) => (
      <div key={l.newNo} class="split-row revealed">
        {half(l.oldNo, l.text)}
        {half(l.newNo, l.text)}
      </div>
    ));
}

function SplitTable({ file, placement }: { file: FileDiff; placement: Placement }) {
  const ctx = useReview();
  const d = ctx.draft;
  const hidden = useHiddenLines(file);
  const rows = hiddenRows(file.path);
  return (
    <div class="diff split">
      {file.hunks.map((h, i) => {
        const words = wordHighlights(h);
        const code = highlightHunk(file.path, h);
        return (
        <div key={i}>
          {hidden(i, rows)}
          <div class="hunk-head">{h.header}</div>
          {pairLines(h).map((row, j) => {
            const threads = [
              ...(row.left?.oldNo !== undefined ? placement.byLine[lineKey('old', row.left.oldNo)] ?? [] : []),
              ...(row.right?.newNo !== undefined ? placement.byLine[lineKey('new', row.right.newNo)] ?? [] : []),
            ];
            const draftHere =
              !!d && d.path === file.path && (d.side === 'old' ? row.left?.oldNo === d.end : row.right?.newNo === d.end);
            return (
              <Fragment key={j}>
                <div class="split-row">
                  <Half file={file} line={row.left} side="old" words={words} code={code} />
                  <Half file={file} line={row.right} side="new" words={words} code={code} />
                </div>
                <AgentNotes file={file} oldNo={row.left?.oldNo} newNo={row.right?.newNo} />
                {threads.length > 0 && <div class="row-extra"><CommentThread comments={threads} /></div>}
                {draftHere && (
                  <div class="row-extra">
                    <CommentBox heading={describeDraft(d!)} hint={RANGE_HINT} notice={d?.notice} initial={d?.text} onTextChange={ctx.setDraftText} onCancel={ctx.cancelDraft} code={d!.side === 'new' ? d!.code : undefined} onSubmit={(t, label) => (label ? ctx.submitDraft(t, label) : ctx.submitDraft(t))} />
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

export function SplitFile({ file, index, viewedState }: { file: FileDiff; index: number; viewedState?: ViewedProps }) {
  const ctx = useReview();
  const placement = placeComments(file, ctx.comments);
  return (
    <FileFrame file={file} index={index} placement={placement} viewedState={viewedState} whitespaceOnly={file.hunks.length === 0 && file.status === 'modified'}>
      <SplitTable file={file} placement={placement} />
    </FileFrame>
  );
}
