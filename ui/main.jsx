import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './app';
import FloatingChat from './floating';
import { Recover } from './recover';
import './styles.css';

createRoot(document.getElementById('root')).render(<Recover>{window.floating ? <FloatingChat /> : <App />}</Recover>);
