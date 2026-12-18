import type { ComponentChildren } from 'preact';
import { DEFAULT_SETTINGS, FONT_SIZES, TAB_SIZES, type Settings } from '../settings';
import { Modal } from './Modal';

function Choice<T extends string>(props: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div class="seg" role="group" aria-label={props.label}>
      {props.options.map(([value, text]) => (
        <button key={value} class={props.value === value ? 'on' : ''} aria-pressed={props.value === value} onClick={() => props.onChange(value)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function Row(props: { label: string; hint?: string; children: ComponentChildren }) {
  return (
    <div class="setting">
      <div>
        <div class="setting-label">{props.label}</div>
        {props.hint && <div class="setting-hint">{props.hint}</div>}
      </div>
      <div class="setting-control">{props.children}</div>
    </div>
  );
}

function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <input type="checkbox" aria-label={props.label} checked={props.checked} onChange={(e) => props.onChange((e.target as HTMLInputElement).checked)} />;
}

export function SettingsDialog(props: { settings: Settings; onChange: (change: Partial<Settings>) => void; onClose: () => void }) {
  const { settings: s, onChange } = props;
  return (
    <Modal
      title="Settings"
      onClose={props.onClose}
      footer={
        <>
          <button class="quiet" onClick={() => onChange(DEFAULT_SETTINGS)}>Reset to defaults</button>
          <span class="spacer" />
          <button class="primary" onClick={props.onClose}>Done</button>
        </>
      }
    >
      <h3 class="setting-group">Appearance</h3>
      <Row label="Theme">
        <Choice label="Theme" value={s.theme} options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]} onChange={(theme) => onChange({ theme })} />
      </Row>
      <Row label="Code font size">
        <select aria-label="Code font size" value={s.fontSize} onChange={(e) => onChange({ fontSize: Number((e.target as HTMLSelectElement).value) })}>
          {FONT_SIZES.map((n) => <option key={n} value={n}>{n} px</option>)}
        </select>
      </Row>
      <h3 class="setting-group">Diff</h3>
      <Row label="Layout">
        <Choice label="Diff layout" value={s.layout} options={[['unified', 'Unified'], ['split', 'Split']]} onChange={(layout) => onChange({ layout })} />
      </Row>
      <Row label="Wrap long lines" hint="Split view always wraps.">
        <Toggle label="Wrap long lines" checked={s.wrap} onChange={(wrap) => onChange({ wrap })} />
      </Row>
      <Row label="Syntax highlighting">
        <Toggle label="Syntax highlighting" checked={s.highlight} onChange={(highlight) => onChange({ highlight })} />
      </Row>
      <Row label="Tab width">
        <select aria-label="Tab width" value={s.tabSize} onChange={(e) => onChange({ tabSize: Number((e.target as HTMLSelectElement).value) })}>
          {TAB_SIZES.map((n) => <option key={n} value={n}>{n} spaces</option>)}
        </select>
      </Row>
      <h3 class="setting-group">Prompt</h3>
      <div class="setting stacked">
        <label class="setting-label" for="prompt-before">Text before the prompt</label>
        <textarea id="prompt-before" rows={2} placeholder="e.g. You are working in a Kotlin Android app. Keep changes minimal."
          value={s.promptBefore} onInput={(e) => onChange({ promptBefore: (e.target as HTMLTextAreaElement).value })} />
      </div>
      <div class="setting stacked">
        <label class="setting-label" for="prompt-after">Text after the prompt</label>
        <textarea id="prompt-after" rows={2} placeholder="e.g. Run the tests once everything is fixed."
          value={s.promptAfter} onInput={(e) => onChange({ promptAfter: (e.target as HTMLTextAreaElement).value })} />
      </div>
      <Row label="Quote the commented code" hint="Off keeps prompts short: the AI tool reads the files itself.">
        <Toggle label="Quote the commented code" checked={s.promptCode} onChange={(promptCode) => onChange({ promptCode })} />
      </Row>
      <h3 class="setting-group">Review</h3>
      <Row label="Collapse files marked as viewed" hint="A file opens again when it changes.">
        <Toggle label="Collapse files marked as viewed" checked={s.collapseViewed} onChange={(collapseViewed) => onChange({ collapseViewed })} />
      </Row>
      <Row label="Confirm before sending to agent" hint="Off sends all open comments immediately without the modal.">
        <Toggle label="Confirm before sending to agent" checked={s.confirmSendToAgent} onChange={(confirmSendToAgent) => onChange({ confirmSendToAgent })} />
      </Row>
    </Modal>
  );
}
