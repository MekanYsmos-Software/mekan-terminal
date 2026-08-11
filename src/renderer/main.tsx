import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ProjectWindowApp from './ProjectWindowApp';
import './styles/globals.css';

const params = new URLSearchParams(window.location.search);
const projectId = params.get('window') === 'project' ? params.get('projectId') : null;

ReactDOM.createRoot(document.getElementById('root')!).render(
  projectId ? <ProjectWindowApp projectId={projectId} /> : <App />,
);
