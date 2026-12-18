// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/preact';
import { CommentBox } from '../../src/adapters/in/preact/components/CommentBox';

afterEach(cleanup);

describe('CommentBox', () => {
  it('focuses the textarea and scrolls the box into view when it opens', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(<CommentBox onSubmit={() => undefined} onCancel={() => undefined} />);
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('reports typed text and restores initial text', () => {
    Element.prototype.scrollIntoView = vi.fn();
    const onTextChange = vi.fn();
    render(<CommentBox initial="kept" onTextChange={onTextChange} onSubmit={() => undefined} onCancel={() => undefined} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(box.value).toBe('kept');
    fireEvent.input(box, { target: { value: 'kept and more' } });
    expect(onTextChange).toHaveBeenCalledWith('kept and more');
  });

  it('submits the trimmed text with Cmd+Enter and cancels with Escape', () => {
    Element.prototype.scrollIntoView = vi.fn();
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(<CommentBox onSubmit={onSubmit} onCancel={onCancel} />);
    const box = screen.getByRole('textbox');
    fireEvent.input(box, { target: { value: '  hello  ' } });
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(onSubmit).toHaveBeenCalledWith('hello');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('CommentBox heading', () => {
  it('shows the heading and hint above the text area', () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(<CommentBox heading="Lines 2–3 (new)" hint="Shift-click another + to extend" onSubmit={() => undefined} onCancel={() => undefined} />);
    expect(screen.getByText('Lines 2–3 (new)')).toBeTruthy();
    expect(screen.getByText('Shift-click another + to extend')).toBeTruthy();
  });
});

describe('CommentBox notice', () => {
  it('shows a notice above the text area', () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(<CommentBox notice="Can't extend into another file." onSubmit={() => undefined} onCancel={() => undefined} />);
    expect(screen.getByText("Can't extend into another file.")).toBeTruthy();
  });
});
