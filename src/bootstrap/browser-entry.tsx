import { render } from 'preact';
import { Workspace } from '../adapters/in/preact/Workspace';
import '../adapters/in/preact/theme.css';
import { createNavigator } from './navigator';

render(<Workspace navigator={createNavigator()} />, document.getElementById('app')!);
