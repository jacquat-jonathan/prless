import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { changesCommentStatus } from '../../../../domain/comment';
import type { Comment, ReplyOutcome } from '../../../../domain/types';
import { useReview } from '../review-context';
import { CommentBox } from './CommentBox';
import { Markdown } from './Markdown';

/** Where a comment points: its line or lines (marked when on the old side), the whole file, or the change. */
export function commentPlace(c: Comment): string {
  const a = c.anchor;
  if (a) {
    const lines = a.startLine === a.endLine ? `Line ${a.startLine}` : `Lines ${a.startLine}–${a.endLine}`;
    return a.side === 'old' ? `${lines} (old)` : lines;
  }
  if (c.scope === 'file') return 'Whole file';
  return c.scope === 'overall' ? 'General' : '';
}

/** The badge on each agent answer that says what the agent did. */
const OUTCOME_LABELS: Record<ReplyOutcome, string> = { fixed: 'Fixed', 'wont-fix': "Won't fix", question: 'Question' };
/** An answered thread's badge, from the outcome of its latest agent answer; a plain answer stays "answered". */
const ANSWERED_BADGES: Record<ReplyOutcome, { class: string; label: string }> = {
  fixed: { class: 'badge outcome-fixed', label: 'fixed' },
  'wont-fix': { class: 'badge warn', label: "won't fix" },
  question: { class: 'badge attention', label: 'needs your reply' },
};

function ReplyBox(props: {
  value: string;
  placeholder: string;
  onChange: (text: string) => void;
  onSubmit: (text: string) => void;
}) {
  const ok = props.value.trim().length > 0;
  const submit = () => {
    if (ok) props.onSubmit(props.value.trim());
  };
  return (
    <div class="comment-box reply-box">
      <textarea
        rows={2}
        value={props.value}
        placeholder={props.placeholder}
        onInput={(e) => props.onChange((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') submit();
        }}
      />
      <div class="actions">
        <button class="primary" disabled={!ok} onClick={submit}>Reply</button>
      </div>
    </div>
  );
}

function CommentItem({ c, nested, children }: { c: Comment; nested: boolean; children?: ComponentChildren }) {
  const ctx = useReview();
  const [expanded, setExpanded] = useState(false);
  const key = `edit:${c.id}`;
  const editing = ctx.textDrafts[key];
  const replyKey = `reply:${c.id}`;
  const replying = ctx.textDrafts[replyKey];
  const agentReplies = ctx.replies?.filter((reply) => reply.commentId === c.id) ?? [];
  const latestOutcome = agentReplies.at(-1)?.outcome;
  const answeredBadge = latestOutcome ? ANSWERED_BADGES[latestOutcome] : { class: 'badge', label: 'answered' };
  const collapsed = !nested && c.status === 'resolved' && !expanded && !editing && !replying;
  const showInlineReply = !editing && !nested && !collapsed && (c.status === 'answered' || agentReplies.length > 0);
  const where = commentPlace(c);
  const link = c.anchor?.side === 'new' && !c.outdated ? ctx.editorLink?.(c.anchor.path, c.anchor.startLine) : undefined;
  if (collapsed) {
    return (
      <div class={`comment resolved collapsed${c.outdated ? ' outdated' : ''}`}>
        <div class="meta">
          <button class="collapse-toggle" aria-expanded={false} onClick={() => setExpanded(true)}>▸</button>
          {where && <span class="where">{where}</span>}
          {c.label && <span class={`badge label-${c.label}`}>{c.label}</span>}
          <span class="badge">resolved</span>
          {c.outdated && <span class="badge warn">outdated</span>}
          <span class="resolved-preview" onClick={() => setExpanded(true)}>{c.text}</span>
          <span class="spacer" />
          <button onClick={() => setExpanded(true)}>Show</button>
          {changesCommentStatus(c.status, 'reopen') && <button onClick={() => ctx.changeStatus([c.id], 'reopen')}>Reopen</button>}
          <button class="danger" onClick={() => ctx.deleteComment(c.id)}>Delete</button>
        </div>
      </div>
    );
  }
  return (
    <div class={`comment ${c.status}${c.outdated ? ' outdated' : ''}`}>
      <div class="meta">
        {!nested && c.status === 'resolved' && (
          <button class="collapse-toggle" aria-expanded={true} title="Collapse resolved comment" onClick={() => setExpanded(false)}>▾</button>
        )}
        {where && (link ? <a class="where" href={link} title="Open this line in your editor">{where}</a> : <span class="where">{where}</span>)}
        {c.label && <span class={`badge label-${c.label}`}>{c.label}</span>}
        {c.status === 'sent' && <span class="badge">sent</span>}
        {c.status === 'answered' && <span class={answeredBadge.class}>{answeredBadge.label}</span>}
        {c.status === 'resolved' && <span class="badge">resolved</span>}
        {c.outdated && <span class="badge warn">outdated</span>}
        <span class="spacer" />
        {!editing && !showInlineReply && !replying && <button onClick={() => ctx.openTextDraft(replyKey)}>Reply</button>}
        {!editing && c.status === 'open' && <button onClick={() => { ctx.openTextDraft(key); ctx.setTextDraft(key, c.text); }}>Edit</button>}
        {changesCommentStatus(c.status, 'reopen') && <button onClick={() => ctx.changeStatus([c.id], 'reopen')}>Reopen</button>}
        {changesCommentStatus(c.status, 'resolve') && <button onClick={() => ctx.changeStatus([c.id], 'resolve')}>Resolve</button>}
        <button class="danger" onClick={() => ctx.deleteComment(c.id)}>Delete</button>
      </div>
      {editing ? (
        <CommentBox
          initial={editing.text}
          onTextChange={(text) => ctx.setTextDraft(key, text)}
          submitLabel="Save"
          initialLabel={c.label}
          code={c.anchor?.side === 'new' ? c.anchor.code : undefined}
          onCancel={() => ctx.cancelTextDraft(key)}
          onSubmit={async (t, label) => {
            await (label === undefined ? ctx.editComment(c.id, t) : ctx.editComment(c.id, t, label));
          }}
        />
      ) : (
        <div class="question">
          <span class="author-label">You</span>
          <Markdown class="text md" text={c.text} original={c.anchor?.side === 'new' ? c.anchor.code : undefined} />
        </div>
      )}
      {agentReplies.map((reply) => (
        <div class="agent-reply" key={reply.id}>
          <span class="author-label agent-label">Agent</span>
          {reply.outcome && <span class={`badge outcome-${reply.outcome}`}>{OUTCOME_LABELS[reply.outcome]}</span>}
          <Markdown class="text md" text={reply.text} />
        </div>
      ))}
      {children}
      {showInlineReply ? (
        <ReplyBox
          value={replying?.text ?? ''}
          placeholder={latestOutcome === 'question' ? "Answer the agent's question… Cmd+Enter to send." : 'Write a reply… Cmd+Enter to send.'}
          onChange={(text) => {
            if (text.length === 0) ctx.cancelTextDraft(replyKey);
            else ctx.setTextDraft(replyKey, text);
          }}
          onSubmit={async (t) => {
            await ctx.replyTo(c, t);
          }}
        />
      ) : replying && (
        <CommentBox
          initial={replying.text}
          onTextChange={(text) => ctx.setTextDraft(replyKey, text)}
          submitLabel="Reply"
          onCancel={() => ctx.cancelTextDraft(replyKey)}
          onSubmit={async (t) => {
            await ctx.replyTo(c, t);
          }}
        />
      )}
    </div>
  );
}

/** Each comment with its replies nested under it. A reply whose parent is not in this list shows at the top. */
export function CommentThread({ comments }: { comments: Comment[] }) {
  const present = new Set(comments.map((c) => c.id));
  const roots = comments.filter((c) => !c.parentId || !present.has(c.parentId));
  const render = (c: Comment, nested: boolean) => (
    <div class={nested ? 'reply-item' : undefined} key={c.id}>
      <CommentItem c={c} nested={nested}>{comments.filter((r) => r.parentId === c.id).map((r) => render(r, true))}</CommentItem>
    </div>
  );
  return <div class="thread">{roots.map((c) => render(c, false))}</div>;
}
