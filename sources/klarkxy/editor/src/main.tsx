import React from 'react';
import { createRoot } from 'react-dom/client';

import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import '@mantine/core/styles.css';
import './styles.css';
import './toolbar.css';
import './editor.css';

import { App } from './App';

const host = document.getElementById('root');
if (host) {
  createRoot(host).render(
    React.createElement(React.StrictMode, null, React.createElement(App)),
  );
}
