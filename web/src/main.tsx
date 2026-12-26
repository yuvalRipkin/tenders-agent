import '@fontsource-variable/schibsted-grotesk/wght.css';
import '@fontsource/ibm-plex-sans-hebrew/hebrew-400.css';
import '@fontsource/ibm-plex-sans-hebrew/hebrew-600.css';
import './app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { connectChat } from './data/chat.ts';
import { savedSource } from './data/saved.ts';

const root = document.getElementById('root');
if (!root) throw new Error('The page has no element for the app.');
const source = savedSource();
// The server writes this on the page. A host that has only files has no agent to talk with.
const provider = document.documentElement.dataset['chat'];
if (provider) source.chat = { provider, say: connectChat(() => source.company()) };
createRoot(root).render(
  <StrictMode>
    <App source={source} />
  </StrictMode>,
);
