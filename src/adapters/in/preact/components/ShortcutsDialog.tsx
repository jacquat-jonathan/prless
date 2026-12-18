import { keyLabel, type Command, type CommandGroup } from '../commands';
import { Modal } from './Modal';

const GROUPS: CommandGroup[] = ['Navigate', 'Review', 'View'];

export function ShortcutsDialog(props: { commands: Command[]; onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={props.onClose}>
      <section>
        <h3 class="setting-group">Commenting</h3>
        <p class="help-text">Hover a line and click + to comment. Shift-click another line to select a range.</p>
      </section>
      {GROUPS.map((group) => (
        <section key={group}>
          <h3 class="setting-group">{group}</h3>
          <dl class="shortcuts">
            {props.commands
              .filter((c) => c.group === group && c.key)
              .map((c) => (
                <div key={c.id} class="shortcut">
                  <dt><kbd>{keyLabel(c)}</kbd></dt>
                  <dd>{c.title}</dd>
                </div>
              ))}
          </dl>
        </section>
      ))}
      <p class="setting-hint">Shortcuts pause while you type in a field. Escape closes any dialog.</p>
    </Modal>
  );
}
