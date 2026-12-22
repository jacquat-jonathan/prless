import { useEffect, useRef, useState } from 'preact/hooks';
import { fenced } from '../../../../domain/suggestion';
import { COMMENT_LABELS, type CommentLabel } from '../../../../domain/types';

const LABEL_HINTS: Record<CommentLabel, string> = {
  blocking: 'Must be fixed', nit: 'Optional polish', question: 'Wants an answer rather than a change',
};

export function CommentBox(props: {
  /** The label is given only when it changed: null when the comment lost the one it had. */
  onSubmit: (text: string, label?: CommentLabel | null) => void;
  initialLabel?: CommentLabel;
  /** The commented lines, when they can be replaced: offers to suggest a change to them. */
  code?: string[];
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
  const [label, setLabel] = useState<CommentLabel | null>(props.initialLabel ?? null);
  const change = (value: string) => {
    setText(value);
    props.onTextChange?.(value);
  };
  const suggest = () => {
    const before = text.trimEnd();
    change(`${before}${before ? '\n\n' : ''}${fenced(props.code!.map((line) => line.replace(/\r$/, '')), 'suggestion')}`);
    ref.current?.focus();
  };
  const submit = () => {
    if (label === (props.initialLabel ?? null)) props.onSubmit(text.trim());
    else props.onSubmit(text.trim(), label);
  };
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
        onInput={(e) => change((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && ok) submit();
          if (e.key === 'Escape') props.onCancel();
        }}
      />
      <div class="actions">
        <span class="label-picker" role="group" aria-label="Label">
          {COMMENT_LABELS.map((name) => (
            <button key={name} type="button" class={`label-${name}${label === name ? ' on' : ''}`} aria-pressed={label === name} title={LABEL_HINTS[name]}
              onClick={() => setLabel(label === name ? null : name)}>{name}</button>
          ))}
        </span>
        {props.code && <button type="button" class="quiet" title="Write the exact code these lines should become" onClick={suggest}>Suggest change</button>}
        <span class="spacer" />
        <button onClick={props.onCancel}>Cancel</button>
        <button class="primary" disabled={!ok} onClick={submit}>
          {props.submitLabel ?? 'Add comment'}
        </button>
      </div>
    </div>
  );
}
