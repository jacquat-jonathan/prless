import { render } from 'preact';
import { App } from '../adapters/in/preact/App';
import '../adapters/in/preact/theme.css';
import { createBrowserSession } from './browser';

render(<App session={createBrowserSession()} />, document.getElementById('app')!);
