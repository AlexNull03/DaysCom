import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './app';
import FloatingChat from './floating';
import './styles.css';

createRoot(document.getElementById('root')).render(window.floating ? <FloatingChat /> : <App />);
