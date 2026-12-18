import { useEffect, useRef, useState } from 'preact/hooks';

export function CommentBox(props: {
  onSubmit: (text: string) => void;
  onCancel: () => void;
  onTextChange?: (text: string) => void;
  initial?: string;
  submitLabel?: string;
  heading?: string;
  hint?: string;
  notice?: string;
}) {
  const [text, setText] = useState(props.initial ?? '');
  const ref = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Focus without the browser's own scrolling, then scroll the whole box into view; the CSS scroll
    // margin keeps it clear of the sticky top bar and file header.
    ref.current?.focus({ preventScroll: true });
    boxRef.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  const ok = text.trim().length > 0;
  return (
    <div class="comment-box" ref={boxRef}>
      {props.heading && <div class="box-heading">{props.heading}</div>}
      {props.hint && <div class="box-hint">{props.hint}</div>}
      {props.notice && <div class="box-notice" role="status">{props.notice}</div>}
      <textarea
        ref={ref}
        rows={3}
        value={text}
        placeholder="Write a comment… Markdown works. Cmd+Enter to add, Esc to cancel."
        onInput={(e) => {
          const v = (e.target as HTMLTextAreaElement).value;
          setText(v);
          props.onTextChange?.(v);
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && ok) props.onSubmit(text.trim());
          if (e.key === 'Escape') props.onCancel();
        }}
      />
      <div class="actions">
        <button onClick={props.onCancel}>Cancel</button>
        <button class="primary" disabled={!ok} onClick={() => props.onSubmit(text.trim())}>
          {props.submitLabel ?? 'Add comment'}
        </button>
      </div>
    </div>
  );
}
