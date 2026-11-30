import { useState } from 'react';

/** Tema claro/oscuro guardado en este navegador. */
export function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'light');
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('connect.theme', next);
    } catch {
      /* sin almacenamiento: el cambio dura esta visita */
    }
    setTheme(next);
  };
  return [theme, toggle];
}
